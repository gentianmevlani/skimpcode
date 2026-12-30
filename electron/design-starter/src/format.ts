export const money = (amount: number) => amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** Reads the time as written, whatever the time zone of the person looking. */
const parts = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' });
  return (iso: string) => format.format(new Date(`${iso}Z`));
};
export const day = parts({ weekday: 'short', day: 'numeric', month: 'short' });
export const time = parts({ hour: '2-digit', minute: '2-digit' });
