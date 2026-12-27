export const nameSource = '[a-z0-9_-]+'

/** A name that can be written without backticks: letters, digits, `_` and `-`. */
export const nameMatch: RegExp = new RegExp(`^${nameSource}$`, 'i')
