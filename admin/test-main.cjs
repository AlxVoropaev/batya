const { start } = require('./application.cjs')
const { createBackend } = require('./test-backend.cjs')
if (!process.env.KLODIK_ADMIN_TEST_PROFILE) throw Error('A temporary test profile is required')
start({ backendFactory: createBackend, profile: process.env.KLODIK_ADMIN_TEST_PROFILE })
