// Clock and calendar text in the machine's local time.

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `5:20 PM`, in the machine's local time. */
export const formatClock = (date: Date): string => {
  const hours = date.getHours()
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const hour12 = hours % 12 === 0 ? 12 : hours % 12

  return `${hour12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`
}

/** `2 PM`, `2:30 PM`: minutes only when not on the hour. */
export const shortClock = (date: Date): string => {
  const hours = date.getHours()
  const minutes = date.getMinutes()
  const hour12 = hours % 12 === 0 ? 12 : hours % 12

  return `${hour12}${minutes === 0 ? '' : `:${String(minutes).padStart(2, '0')}`} ${hours < 12 ? 'AM' : 'PM'}`
}

/** An ISO time with the machine's own offset: `2026-11-30T17:20:00-08:00`. */
export const isoLocal = (date: Date): string => {
  const pad = (n: number) => String(Math.abs(n)).padStart(2, '0')
  const offset = -date.getTimezoneOffset()
  const sign = offset < 0 ? '-' : '+'

  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`
  )
}
