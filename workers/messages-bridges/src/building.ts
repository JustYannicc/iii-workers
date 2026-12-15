// A value of a model's type put together field by field, its optional fields set one statement at a time, each
// only when it is there, as the model's optional keys want.

/** `T` with its fields writable while it is built. */
export type Building<T> = { -readonly [K in keyof T]: T[K] };
