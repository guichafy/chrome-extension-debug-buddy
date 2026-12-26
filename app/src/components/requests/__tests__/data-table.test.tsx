import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { InterceptedResponse } from '@/types/intercepted';
import { columns, type RequestRow } from '../columns';
import { DataTable } from '../data-table';
import { getRequestTableLabels } from '../tableLabels';

function makeRow(id: string, overrides: Partial<InterceptedResponse>): RequestRow {
	return {
		id,
		request: {
			url: `https://example.test/${id}`,
			status: 200,
			statusText: 'OK',
			headers: {},
			type: 'Fetch',
			timestamp: 1,
			...overrides,
		},
	};
}

// A ordem do array não coincide com a de nenhuma coluna: se o comparador da
// coluna deixar de ser chamado, o desempate por índice devolve b, c, a.
const rows: RequestRow[] = [
	makeRow('b', { timestamp: 2, duration: 30, method: 'POST', status: 500 }),
	makeRow('c', { timestamp: 3, duration: undefined, method: 'GET', status: 200 }),
	makeRow('a', { timestamp: 1, duration: 10, method: 'PUT', status: 404 }),
];

function visibleIds(): string[] {
	return screen
		.getAllByRole('button', { name: /^https:\/\/example\.test\// })
		.map((cell) => cell.textContent?.split('/').at(-1) ?? 'sem-url');
}

function renderTable(data = rows, onSelect = vi.fn()) {
	render(<DataTable columns={columns} data={data} onSelect={onSelect} />);
	return { onSelect };
}

test('ordena por timestamp decrescente por padrão', () => {
	renderTable();
	expect(visibleIds()).toEqual(['c', 'b', 'a']);
});

test.each([
	['timestamp', ['a', 'b', 'c']],
	['duration', ['a', 'b', 'c']],
	['method', ['c', 'b', 'a']],
	['url', ['a', 'b', 'c']],
	['statusCode', ['c', 'a', 'b']],
] as const)('coluna %s usa seu comparador nas duas direções', async (column, ascending) => {
	const user = userEvent.setup();
	renderTable();
	const label = getRequestTableLabels().columns[column];
	const header = () => within(screen.getAllByRole('row')[0]).getByRole('button', { name: label });

	// O primeiro clique em timestamp parte de desc; nas demais, de "sem ordenação".
	// `toggleSorting(isSorted === 'asc')` leva ambos a crescente.
	await user.click(header());
	expect(visibleIds()).toEqual(ascending);
	await user.click(header());
	expect(visibleIds()).toEqual([...ascending].reverse());
});

test('pagina, troca o tamanho da página e volta ao início quando o dataset encolhe', async () => {
	const user = userEvent.setup();
	const many = Array.from({ length: 32 }, (_, i) => makeRow(`r${i}`, { timestamp: i }));
	const { rerender } = render(<DataTable columns={columns} data={many} onSelect={vi.fn()} />);
	expect(visibleIds()).toHaveLength(30);
	expect(visibleIds()[0]).toBe('r31');

	await user.click(screen.getByRole('button', { name: 'Ir para próxima página' }));
	expect(visibleIds()).toEqual(['r1', 'r0']);

	rerender(<DataTable columns={columns} data={many.slice(0, 11)} onSelect={vi.fn()} />);
	expect(visibleIds()[0]).toBe('r10');

	await user.selectOptions(screen.getByRole('combobox'), '5');
	expect(visibleIds()).toEqual(['r10', 'r9', 'r8', 'r7', 'r6']);
});

test('oculta tipo e MIME por padrão e alterna a visibilidade pelo menu', async () => {
	const user = userEvent.setup();
	renderTable();
	const labels = getRequestTableLabels().columns;
	const headerRow = screen.getAllByRole('row')[0];
	expect(within(headerRow).queryByText(labels.mimeType)).toBeNull();

	await user.click(screen.getByRole('button', { name: /colunas/i }));
	await user.click(screen.getByRole('menuitemcheckbox', { name: labels.mimeType }));
	expect(within(headerRow).getByText(labels.mimeType)).toBeInTheDocument();
});

test('clicar na linha seleciona a request', async () => {
	const user = userEvent.setup();
	const { onSelect } = renderTable();
	await user.click(screen.getByRole('button', { name: 'https://example.test/b' }));
	expect(onSelect).toHaveBeenCalledWith('b');
});
