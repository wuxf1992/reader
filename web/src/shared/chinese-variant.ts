import { t } from './i18n/index.ts';
export type ChineseVariant = 'original' | 'simplified' | 'traditional';
export const CHINESE_VARIANTS = [
  {
    value: 'original',
    get label() {
      return t('custom.original');
    },
  },
  {
    value: 'simplified',
    get label() {
      return t('custom.simplified');
    },
  },
  {
    value: 'traditional',
    get label() {
      return t('custom.traditional');
    },
  },
] as const;
