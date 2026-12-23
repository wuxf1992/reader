import type { ExtensionPage } from '../../api/sources.ts';

// These titles belong to the plugin protocol. Interface-language changes must
// never change how existing plugin output is located.
const titles = {
  preferences: ['\u76f4\u64ad\u504f\u597d', 'Live preferences'],
  status: ['\u6765\u6e90\u72b6\u6001', 'Source status'],
  subscription: ['\u76f4\u64ad\u6e90\u8ba2\u9605', 'Live subscription'],
  probe: ['\u6d4b\u6d3b\u7ed3\u679c', 'Availability results'],
} as const;

export function findTvOutput(page: Pick<ExtensionPage, 'outputs'> | undefined, kind: keyof typeof titles) {
  const names: readonly string[] = titles[kind];
  return page?.outputs?.find((output) => names.includes(output.title));
}
