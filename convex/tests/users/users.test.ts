import { registerCore, sessionIdentity } from '@convex-dev/auth/test'
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import { api, internal } from '../../_generated/api'
import schema from '../../schema'
import { modules, signIn, signedInAs } from '../../test.setup'

test('current rejects anonymous callers and returns the signed-in user', async () => {
  const t = convexTest(schema, modules)
  const userId = await t.run((ctx) => ctx.db.insert('users', { name: 'Ada' }))

  await expect(t.query(api.api.users.current, {})).rejects.toThrow(
    'Sign in first.',
  )
  const asAda = await signedInAs(t, userId)
  const user = await asAda.query(api.api.users.current, {})
  expect(user?.name).toBe('Ada')
})

test('a user id where a session id belongs is not signed in', async () => {
  const t = convexTest(schema, modules)
  registerCore(t)
  const userId = await t.run((ctx) => ctx.db.insert('users', { name: 'Ada' }))

  await expect(
    t.withIdentity({ subject: userId }).query(api.api.users.current, {}),
  ).rejects.toThrow('Sign in first.')
})

test('signing out ends access at once', async () => {
  const t = convexTest(schema, modules)
  const userId = await t.run((ctx) => ctx.db.insert('users', { name: 'Ada' }))
  const tokens = await signIn(t, userId)
  const asAda = t.withIdentity(sessionIdentity(tokens))
  await asAda.query(api.api.users.current, {})

  await t.mutation(api.api.auth.signOut, { refreshToken: tokens.refreshToken })
  await expect(asAda.query(api.api.users.current, {})).rejects.toThrow(
    'Sign in first.',
  )
})

test('a new account starts with a workspace led by Matilda', async () => {
  const t = convexTest(schema, modules)
  const userId = await t.mutation(internal.api.users.createUser, {
    method: { name: 'emailPassword', profile: {} },
  })

  const asUser = await signedInAs(t, userId)
  const projects = await asUser.query(api.api.projects.list, {})
  expect(projects).toMatchObject([{ name: 'Matilda' }])
})
