// F1 has no approved metric reader yet. Keep computation synchronous inside the caller's snapshot.
export function execute({ db, context, args, deps }) {
  return { status: 'unavailable' };
}
