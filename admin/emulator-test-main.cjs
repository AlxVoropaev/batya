const { start } = require('./application.cjs')
if (!process.env.BATYA_ADMIN_TEST_PROFILE) throw Error('A temporary test profile is required')
start({ profile: process.env.BATYA_ADMIN_TEST_PROFILE })
