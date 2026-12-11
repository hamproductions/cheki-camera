type Gpu = { requestAdapter: () => Promise<{ features: Set<string>; info?: { isFallbackAdapter?: boolean } } | null> };

export async function hasF16Gpu() {
  const adapter = await (navigator as { gpu?: Gpu }).gpu?.requestAdapter();
  return !!adapter?.features.has("shader-f16") && !adapter.info?.isFallbackAdapter;
}
