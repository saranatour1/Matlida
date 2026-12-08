#!/usr/bin/env node
// Moves a deployment's Convex Auth data from 2.0.0-beta.0 to 2.x.
//
// Beta kept every OAuth account in the core `auth` component. 2.x keeps them in
// each OAuth component (`authGithub`, `authGoogle`), and its `sessions` and
// `refreshTokens` have a new shape, so the old rows must be gone before the 2.x
// schema can be pushed. Run these from the repo root, in order, per deployment:
//
//   1. node scripts/migrate-convex-auth-2.mjs save <file>     beta still deployed
//   2. node scripts/migrate-convex-auth-2.mjs clear           signs everyone out
//   3. push the 2.x Convex code, then deploy the Worker right after it
//   4. node scripts/migrate-convex-auth-2.mjs restore <file>
//   5. pnpm exec convex env remove AUTH_PRIVATE_KEY, then AUTH_JWKS
//
// Do 2 to 4 back to back. Without step 4, each Google or GitHub user gets a
// new, empty user on their next sign-in, and `restore` lists anyone who did.
// `restore` adds each account through the OAuth component's own mutation, one
// `convex run` each, so a sign-in during it can't map one account twice.
// If someone signs in between 2 and 3, the push fails its schema check and
// changes nothing: run `clear` again, and keep the <file> you saved.
//
// Extra arguments go to every `convex` command, so `--prod` or
// `--deployment <name>` picks the deployment. Each step prints the deployment
// it targets first. `save` adds to <file> and never drops a link, so it's safe
// to run again. Keep <file> out of git: it holds user ids.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The beta `provider` of each OAuth account, and the 2.x component it moves to. */
const COMPONENTS = { github: 'authGithub', google: 'authGoogle' }
// `convex data` reads limit + 1 rows in a single page, and 10,000 is the most
// a page can hold.
const LIMIT = 9_999

const [command, ...rest] = process.argv.slice(2)
const file = command === 'clear' ? undefined : rest.shift()
const target = rest

if (
  !['save', 'clear', 'restore'].includes(command) ||
  (command !== 'clear' && !file)
) {
  console.error(
    'usage: migrate-convex-auth-2.mjs save <file> | clear | restore <file> [--prod | --deployment <name>]',
  )
  process.exit(2)
}

// `quiet` keeps the command's own messages, like "There are no documents in
// this table.", out of the output. They still show if the command fails.
const convex = (args, { quiet = false } = {}) =>
  execFileSync('pnpm', ['exec', 'convex', ...args, ...target], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', quiet ? 'pipe' : 'inherit'],
    maxBuffer: 1 << 30,
  })

const rows = (component, table) => {
  const docs = convex(
    [
      'data',
      '--component',
      component,
      table,
      '--format',
      'jsonLines',
      '--limit',
      String(LIMIT),
    ],
    { quiet: true },
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  if (docs.length >= LIMIT)
    throw new Error(`${component}/${table} has too many rows`)
  return docs
}

const readLinks = (path) =>
  existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []

const writeJsonl = (path, docs) =>
  writeFileSync(path, docs.map((doc) => JSON.stringify(doc) + '\n').join(''))

const tempFile = (name) =>
  join(mkdtempSync(join(tmpdir(), 'convex-auth-2-')), name)

const countBy = (links) =>
  Object.keys(COMPONENTS)
    .map((p) => `${p} ${links.filter((l) => l.provider === p).length}`)
    .join(', ')

const deployment = () => {
  if (target.length) return target.join(' ')
  if (process.env.CONVEX_DEPLOYMENT)
    return `${process.env.CONVEX_DEPLOYMENT} (from the environment)`
  const line = existsSync('.env.local')
    ? readFileSync('.env.local', 'utf8').match(/^CONVEX_DEPLOYMENT=(\S+)/m)
    : null
  return line ? `${line[1]} (from .env.local)` : 'unknown'
}
console.log(`deployment: ${deployment()}`)

if (command === 'save') {
  const links = new Map(
    readLinks(file).map((l) => [`${l.provider}:${l.providerAccountId}`, l]),
  )
  for (const { provider, providerAccountId, userId } of rows(
    'auth',
    'accounts',
  )) {
    if (!(provider in COMPONENTS)) continue
    const key = `${provider}:${providerAccountId}`
    const had = links.get(key)
    if (had && had.userId !== userId) {
      throw new Error(
        `${key} belongs to ${had.userId} in ${file}, but to ${userId} now`,
      )
    }
    links.set(key, { provider, providerAccountId, userId })
  }
  writeJsonl(file, [...links.values()])
  console.log(
    `saved ${links.size} OAuth accounts (${countBy([...links.values()])}) to ${file}`,
  )
}

if (command === 'clear') {
  const empty = tempFile('empty.jsonl')
  writeFileSync(empty, '')
  for (const table of ['refreshTokens', 'sessions', 'accounts']) {
    convex([
      'import',
      '--component',
      'auth',
      '--table',
      table,
      '--replace',
      '-y',
      empty,
    ])
    console.log(`cleared auth/${table}`)
  }
}

if (command === 'restore') {
  if (!existsSync(file)) throw new Error(`no backup at ${file}`)
  const saved = readLinks(file)
  const conflicts = []
  for (const [provider, component] of Object.entries(COMPONENTS)) {
    // `convex run` prints a result as JSON when piped, and nothing for null.
    const run = (fn, args) => {
      const out = convex(
        [
          'run',
          '--component',
          component,
          '--codegen',
          'disable',
          '--typecheck',
          'disable',
          `provider:${fn}`,
          JSON.stringify(args),
        ],
        { quiet: true },
      ).trim()
      return out ? JSON.parse(out) : null
    }
    const existing = new Map(
      rows(component, 'accounts').map((a) => [a.providerAccountId, a.userId]),
    )
    let added = 0
    let present = 0
    for (const { providerAccountId, userId } of saved.filter(
      (l) => l.provider === provider,
    )) {
      let now = existing.get(providerAccountId)
      if (now === undefined) {
        // The component's own insert, which rechecks in the same transaction,
        // so a sign-in since the read above can't leave two accounts.
        try {
          run('_internal_dangerous_createAccount', {
            providerAccountId,
            userId,
          })
          added++
          continue
        } catch (error) {
          now = run('getUserIdByAccount', { providerAccountId })
          if (now === null) throw error
        }
      }
      if (now === userId) present++
      else
        conflicts.push({ provider, providerAccountId, userId, newUserId: now })
    }
    console.log(
      `${component}/accounts: added ${added}, already there ${present}`,
    )
  }
  if (conflicts.length) {
    console.error(
      'These people signed in before the restore and got a new user. Their old user keeps their data:',
    )
    for (const c of conflicts) console.error(JSON.stringify(c))
    process.exit(1)
  }
}
