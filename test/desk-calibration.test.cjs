const assert = require('node:assert/strict')
const test = require('node:test')
const { matchAngle, rememberAngle } = require('../app/desk-calibration.mjs')
const { findPage } = require('../app/page-image.mjs')

const upper = [[.35, .5], [.65, .5], [.95, .7], [.05, .7]]
const lower = upper.map(([x, y]) => [x, y + .2])

test('desk calibration interpolates only within observed hinge angles', () => {
  const samples = rememberAngle(rememberAngle([], 95, lower), 85, upper)
  const middle = matchAngle(samples, 90)
  assert.ok(Math.abs(middle[0][1] - .6) < 1e-6)
  assert.equal(matchAngle(samples, 84), upper)
  assert.ok(Math.abs(matchAngle(samples, 86)[0][1] - .52) < 1e-6)
  assert.equal(matchAngle(samples, 98), undefined)
  assert.equal(matchAngle(samples, 80), undefined)
  assert.equal(matchAngle(samples, null), undefined)
  assert.equal(matchAngle(rememberAngle([samples[1]], 110, lower), 95), undefined)
  assert.equal(rememberAngle(samples, 96, upper).length, 2)
})

test('camera without sensor retains a fixed frame', () => {
  const samples = rememberAngle([], null, lower)
  assert.equal(matchAngle(samples, null), lower)
  assert.equal(matchAngle(samples, 90), lower)
  const both = rememberAngle(samples, 85, upper)
  assert.equal(matchAngle(both, 85), upper)
  assert.equal(matchAngle(both, null), lower)
  assert.equal(matchAngle(both, 95), undefined)
})

test('finds four corners at a grazing angle and rejects a clipped sheet', () => {
  const width = 300, height = 180
  const data = new Uint8ClampedArray(width * height * 4)
  const line = (y, left, right) => data.fill(240, (width * y + left) * 4, (width * y + right + 1) * 4)
  for (let i = 0; i <= 40; ++i) line(130 + i, 110 - 2 * i, 190 + 2 * i)
  for (let y = 10; y < 72; ++y) line(y, 25, 255)
  assert.deepEqual(findPage({ data, width, height }, true), [[110,130], [190,130], [270,170], [30,170]])
  line(170, 0, 30)
  assert.equal(findPage({ data, width, height }, true), null)
})
