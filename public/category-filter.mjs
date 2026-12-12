export function selectedCategories(value = '') {
  if (!value) return [];
  if (!value.startsWith('multi:')) return [value];
  try {
    const categories = JSON.parse(value.slice(6));
    if (!Array.isArray(categories) || categories.length > 100 || categories.some((item) => typeof item !== 'string' || !item || item.length > 120)) return [value];
    return [...new Set(categories)];
  } catch {
    return [value];
  }
}

export function encodeCategories(categories) {
  const unique = [...new Set(categories.filter(Boolean))];
  return unique.length > 1 ? `multi:${JSON.stringify(unique)}` : unique[0] || '';
}
