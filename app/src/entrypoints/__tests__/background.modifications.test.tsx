import { render, screen } from '@testing-library/react';
import { ModificationsView } from '@/components/command-center/ModificationsView';
import { bootBackground, makeRule, requestPaused, responsePaused } from '@/test/cdpHarness';

test('compara os headers enviados pela página com os da regra, mesmo se o CDP ecoar a edição', async () => {
	const addHeaders = { Authorization: 'Bearer demo-token', 'X-Debug-Buddy': 'readme' };
	const bg = await bootBackground({
		rules: [makeRule('request', [{ type: 'requestModify', enabled: true, addHeaders }])],
	});
	const original = {
		url: 'https://api.test/api/profile',
		method: 'GET',
		headers: { Accept: '*/*' },
	};
	await bg.paused(requestPaused({ request: original }));
	await bg.paused(
		responsePaused({ request: { ...original, headers: { ...original.headers, ...addHeaders } } }),
	);

	const { indexedDBService } = await import('@/lib/indexedDB');
	const record = bg.history().r1;
	expect(await indexedDBService.getRequest('r1')).toEqual(record);
	expect(JSON.stringify(record)).not.toContain('demo-token');
	render(<ModificationsView request={record} />);
	expect(screen.getByTestId('header-diff-added-authorization')).toHaveTextContent(
		'+ Authorization: [REDACTED]',
	);
	expect(screen.getByTestId('header-diff-added-x-debug-buddy')).toHaveTextContent(
		'+ X-Debug-Buddy: readme',
	);
});

test('transform mostra o preço do servidor antes do preço entregue ao navegador', async () => {
	const bg = await bootBackground({
		rules: [
			makeRule('response', [
				{
					type: 'transform',
					enabled: true,
					mode: 'declarative',
					operations: [{ id: 'price', type: 'replace', path: '$.products[0].price', value: '0' }],
				},
			]),
		],
	});
	const body = '{"products":[{"price":42}]}';
	bg.responders['Fetch.getResponseBody'] = () => ({ body, base64Encoded: false });
	await bg.paused(responsePaused());
	const { indexedDBService } = await import('@/lib/indexedDB');
	const record = bg.history().r1;
	expect(await indexedDBService.getRequest('r1')).toEqual(record);
	render(<ModificationsView request={record} />);
	expect(screen.getByTestId('modifications-diff-body')).toHaveTextContent(/"price":42.*"price":0/);
});
