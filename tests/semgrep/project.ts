// ruleid: ui-only-i18n
import { i18n } from '@/i18n/instance';
// ruleid: ui-only-i18n
import '../../i18n/ui';
// ruleid: ui-only-i18n
import { useTranslation } from 'react-i18next';
// ok: ui-only-i18n
import { Message } from '@/types/messages';

// ruleid: no-focused-tests
test.only('isolado', () => {});
// ruleid: no-focused-tests
test.describe.only('grupo isolado', () => {});
// ruleid: no-focused-tests
it.only('isolado', () => {});
// ok: no-focused-tests
test('normal', () => {});
// ok: no-focused-tests
collection.only('item');
