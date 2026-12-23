/** What a form's field holds, without the spaces a paste brings along. */
export const typed = (form: FormData, name: string): string => {
  const value = form.get(name);
  return value === null || value instanceof File ? "" : value.trim();
};
