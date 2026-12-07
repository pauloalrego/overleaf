// Creates the TEST-ONLY local admin used for /login/legacy on the dev instance.
// Usage (from services/web, same env as dev-up.sh): see README.
import crypto from 'node:crypto'
import AuthenticationManager from '../../../../app/src/Features/Authentication/AuthenticationManager.mjs'
import UserCreator from '../../../../app/src/Features/User/UserCreator.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'

const email = 'admin@example.com'
const password = 'test-only-admin-pw-1234'

const existing = await UserGetter.promises.getUserByMainEmail(email)
if (existing) {
  console.log(`admin ${email} already exists`)
} else {
  await UserCreator.promises.createNewUser({
    email,
    isAdmin: true,
    hashedPassword: await AuthenticationManager.promises.hashPassword(password),
    analyticsId: crypto.randomUUID(),
  })
  console.log(`created admin ${email}`)
}
process.exit(0)
