// The real bridge comes from the preload. In a plain browser, ?demo=<name> plays a fixture instead.
export async function getBridge() {
  if (window.unpixel) return { bridge: window.unpixel, demo: false, name: '' };
  const name = new URLSearchParams(location.search).get('demo') || 'rocket';
  const { createMockBridge } = await import('./fixtures/mock.js');
  return { bridge: createMockBridge(name), demo: true, name };
}
