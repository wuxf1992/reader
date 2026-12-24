export function rememberLivePage<T>(cache: Map<string, T>, key: string, entry: T) {
  cache.delete(key);
  cache.set(key, entry);
  if (cache.size > 12) cache.delete(cache.keys().next().value!);
}
