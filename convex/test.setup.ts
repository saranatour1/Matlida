/// <reference types="vite/client" />
import { registerCore, sessionIdentity } from '@convex-dev/auth/test'
import { components } from './_generated/api'
import shoppingSchema from './components/shopping/schema'
import studySchema from './components/study/schema'
import type { Id } from './_generated/dataModel'
import type schema from './schema'
import type { TestConvex } from 'convex-test'

/** Every Convex module, for `convexTest(schema, modules)`. */
export const modules = import.meta.glob('./**/*.*s')

const DAY = 24 * 60 * 60
const withAuth = new WeakSet<object>()

/** Starts a Convex Auth session for `userId` and returns its tokens. */
export const signIn = async (
  t: TestConvex<typeof schema>,
  userId: Id<'users'>,
) => {
  if (!withAuth.has(t)) {
    registerCore(t)
    withAuth.add(t)
  }
  return await t.mutation(components.auth.public._internal_dangerous_signIn, {
    claims: { method: 'test', profile: {} },
    componentPath: 'auth',
    userId,
    accessTokenTtlSeconds: 15 * 60,
    refreshInactivityTimeoutSeconds: 30 * DAY,
    sessionMaxLifetimeSeconds: 30 * DAY,
  })
}

/**
 * `t` acting as `userId`. Each call finds the user through the session, the
 * way it does in production.
 */
export const signedInAs = async (
  t: TestConvex<typeof schema>,
  userId: Id<'users'>,
) => t.withIdentity(sessionIdentity(await signIn(t, userId)))

/** The shopping component, for tests that buy or watch: `registerShopping(t)` after `convexTest`. */
const shoppingModules = import.meta.glob('./components/shopping/**/*.ts')
export const registerShopping = (t: {
  registerComponent: (
    name: string,
    schema: typeof shoppingSchema,
    modules: typeof shoppingModules,
  ) => unknown
}) => t.registerComponent('shopping', shoppingSchema, shoppingModules)

/** The study component, for tests that make decks or check in: `registerStudy(t)` after `convexTest`. */
const studyModules = import.meta.glob('./components/study/**/*.ts')
export const registerStudy = (t: {
  registerComponent: (
    name: string,
    schema: typeof studySchema,
    modules: typeof studyModules,
  ) => unknown
}) => t.registerComponent('study', studySchema, studyModules)
