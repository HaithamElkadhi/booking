import test, { before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { createServer } from 'vite'

process.env.VITE_AIRTABLE_TOKEN = 'test-token'

const ONLINE = 'Online'
const IN_PERSON = 'En présence'
const realFetch = globalThis.fetch
let server, api, availability

before(async () => {
  server = await createServer({ server: { middlewareMode: true, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })
  api = await server.ssrLoadModule('/src/lib/api.js')
  availability = await server.ssrLoadModule('/src/lib/availability.js')
})
after(() => server.close())
afterEach(() => { globalThis.fetch = realFetch })

const day = DateTime.now().setZone('Europe/Rome').plus({ days: 2 }).startOf('day')
const at = (hour, minute = 0) => day.set({ hour, minute })
const booking = (start, mode, extra = {}) => ({
  id: 'recExisting',
  fields: { 'Date & Time': start.toUTC().toISO(), Mode: mode, 'Booking Status': 'Scheduled', ...extra },
})
const rule = {
  id: 'recRule',
  fields: { 'Day of Week': day.setLocale('en-US').toFormat('cccc'), 'Start Time': '12:00', 'End Time': '13:00', 'Slot Duration (min)': 15, Active: true },
}
const openTimes = (scheduledBookings) =>
  availability
    .computeAvailableSlots({ dates: [day], rules: [rule], blocks: [], scheduledBookings })
    .get(day.toFormat('yyyy-LL-dd'))
    .map((slot) => slot.startDT.toFormat('HH:mm'))

for (const mode of [ONLINE, IN_PERSON]) {
  test(`a time booked ${mode} is no longer offered`, () => {
    assert.deepEqual(openTimes([booking(at(12), mode)]), ['12:15', '12:30', '12:45'])
  })
}

test('a booking hides every slot it overlaps', () => {
  assert.deepEqual(openTimes([booking(at(12), ONLINE, { 'Duration (min)': 30 })]), ['12:30', '12:45'])
  assert.deepEqual(openTimes([booking(at(12, 10), IN_PERSON)]), ['12:30', '12:45'])
})

function stubAirtable(scheduled) {
  const created = []
  globalThis.fetch = async (url, options = {}) => {
    if (options.method === 'POST') {
      const { fields } = JSON.parse(options.body)
      created.push(fields)
      return Response.json({ id: 'recNew', fields })
    }
    const isBooking = String(url).includes('tblYHIcXwoMupWnaC')
    return Response.json({ records: isBooking ? scheduled : [{ id: 'recProspect', fields: {} }] })
  }
  return created
}
const submit = (mode) =>
  api.submitBooking({
    slot: { startDT: at(12), endDT: at(12, 15), durationMin: 15 },
    studentName: 'Test Student', email: 'test@example.com', phone: '12345678', meetingType: 'Intro Call', mode, bookingNameLabel: 'Test',
  })

for (const [existing, wanted] of [[ONLINE, IN_PERSON], [IN_PERSON, ONLINE], [ONLINE, ONLINE], [IN_PERSON, IN_PERSON]]) {
  test(`a time taken ${existing} meanwhile is refused ${wanted}`, async () => {
    const created = stubAirtable([booking(at(12), existing)])
    await assert.rejects(submit(wanted), { code: 'SLOT_TAKEN' })
    assert.equal(created.length, 0)
  })
}

test('a free time is booked', async () => {
  const created = stubAirtable([booking(at(12, 15), ONLINE)])
  await submit(IN_PERSON)
  assert.equal(created.length, 1)
  assert.equal(created[0].Mode, IN_PERSON)
})
