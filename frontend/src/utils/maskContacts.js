// Replaces contact details with placeholders before a CV leaves the browser.
// The AI does not need them to judge a CV, and the user adds them back to the final text.

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
// "+" and 9+ more digits (any country), or a Kazakh/Russian number: 8 or 7 and ten digits.
// A plain run of digits ("2019 2020 2021", "GPA 3.85") is not a phone.
const PHONE = /(?<![\w@])(?:\+\d[\d\s().-]{8,}\d|[78][\s(.-]*\d{3}[\s).-]*\d{3}[\s.-]*\d{2}[\s.-]*\d{2})(?!\d)/g
const HANDLE = /(?<![\w@])@[A-Za-z]\w{3,31}\b/g

export function maskContacts(text) {
  return String(text ?? '')
    .replace(EMAIL, '[EMAIL]')
    .replace(PHONE, '[PHONE]')
    .replace(HANDLE, '[TELEGRAM]')
}
