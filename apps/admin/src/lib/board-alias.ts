/**
 * Staff never see the names of the outside boards: Hulusport shows as mr-x and Narobet as mr-z.
 * Apply this to text that comes from the server (source names, review titles, error messages) at
 * render time only; never to a value sent back to the API.
 */
export function boardAlias(text: string): string {
  return text.replace(/hulusport/gi, 'mr-x').replace(/narobet/gi, 'mr-z');
}
