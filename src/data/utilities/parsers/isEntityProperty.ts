/** Whether a property is written `<record>.<field>`. The field may be any name backticks allow, the record only a plain one. */
export const isEntityProperty = (property: string): boolean => /^[a-z0-9_-]+\.[^.]+$/i.test(property)
