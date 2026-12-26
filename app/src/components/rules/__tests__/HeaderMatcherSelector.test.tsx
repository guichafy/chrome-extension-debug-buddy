import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import type { Matcher } from '@/types/rules';
import { HeaderMatcherSelector } from '../HeaderMatcherSelector';

const baseHeaders = {
	requestHeaders: { authorization: 'Bearer secret', accept: 'application/json' },
	responseHeaders: { 'content-type': 'application/json', 'cache-control': 'no-cache' },
};

describe('HeaderMatcherSelector', () => {
	test('lista todos headers de request e response', () => {
		const matchers: Matcher[] = [];
		render(
			<HeaderMatcherSelector
				stage="response"
				headers={baseHeaders}
				matchers={matchers}
				onChange={vi.fn()}
			/>,
		);
		expect(screen.getByText('authorization')).toBeInTheDocument();
		expect(screen.getByText('accept')).toBeInTheDocument();
		expect(screen.getByText('content-type')).toBeInTheDocument();
		expect(screen.getByText('cache-control')).toBeInTheDocument();
	});

	test('mantém os headers da resposta quando a captura não inclui headers da requisição', () => {
		render(
			<HeaderMatcherSelector
				stage="response"
				headers={{ responseHeaders: baseHeaders.responseHeaders }}
				matchers={[]}
				onChange={vi.fn()}
			/>,
		);
		expect(screen.getByText('content-type')).toBeInTheDocument();
		expect(screen.getByText('cache-control')).toBeInTheDocument();
	});

	test('marca o checkbox quando matcher já existe nos matchers', () => {
		const matchers: Matcher[] = [
			{
				type: 'header',
				enabled: true,
				headerType: 'request',
				name: 'accept',
				value: 'application/json',
			},
		];
		render(
			<HeaderMatcherSelector
				stage="response"
				headers={baseHeaders}
				matchers={matchers}
				onChange={vi.fn()}
			/>,
		);
		const row = screen.getByTestId('header-matcher-row-request-accept');
		const checkbox = within(row).getByRole('checkbox');
		expect(checkbox).toHaveAttribute('data-state', 'checked');
	});

	test('mascara valor de header sensível (authorization)', () => {
		render(
			<HeaderMatcherSelector
				stage="response"
				headers={baseHeaders}
				matchers={[]}
				onChange={vi.fn()}
			/>,
		);
		const row = screen.getByTestId('header-matcher-row-request-authorization');
		expect(row).not.toHaveTextContent('Bearer secret');
	});

	test('clicar checkbox de header não selecionado adiciona HeaderMatcher via onChange', () => {
		const onChange = vi.fn();
		render(
			<HeaderMatcherSelector
				stage="response"
				headers={baseHeaders}
				matchers={[]}
				onChange={onChange}
			/>,
		);
		const row = screen.getByTestId('header-matcher-row-response-content-type');
		fireEvent.click(within(row).getByRole('checkbox'));
		expect(onChange).toHaveBeenCalledTimes(1);
		const updated = onChange.mock.calls[0][0] as Matcher[];
		expect(updated).toEqual([
			expect.objectContaining({
				type: 'header',
				headerType: 'response',
				name: 'content-type',
				value: 'application/json',
				enabled: true,
			}),
		]);
	});

	test('clicar checkbox de header já selecionado remove HeaderMatcher via onChange', () => {
		const onChange = vi.fn();
		const existing: Matcher[] = [
			{
				type: 'header',
				enabled: true,
				headerType: 'response',
				name: 'content-type',
				value: 'application/json',
			},
			{ type: 'url', enabled: true, pattern: '/api', isRegex: false },
		];
		render(
			<HeaderMatcherSelector
				stage="response"
				headers={baseHeaders}
				matchers={existing}
				onChange={onChange}
			/>,
		);
		const row = screen.getByTestId('header-matcher-row-response-content-type');
		fireEvent.click(within(row).getByRole('checkbox'));
		expect(onChange).toHaveBeenCalledTimes(1);
		const updated = onChange.mock.calls[0][0] as Matcher[];
		expect(updated).toEqual([{ type: 'url', enabled: true, pattern: '/api', isRegex: false }]);
	});

	test('renderiza mensagem se ambos requestHeaders e responseHeaders vazios', () => {
		render(
			<HeaderMatcherSelector
				stage="response"
				headers={{ requestHeaders: {}, responseHeaders: {} }}
				matchers={[]}
				onChange={vi.fn()}
			/>,
		);
		expect(screen.getByText(/nenhum header capturado/i)).toBeInTheDocument();
	});

	test('container scroll usa overflow-y-auto + max-h responsivo (sem ScrollArea Radix)', () => {
		// Regression UX: tabela cortava sem indicação porque Radix ScrollArea
		// type="hover" escondia a scrollbar até hover. Trocamos para scroll
		// nativo, que mostra scrollbar sempre em overflow.
		render(
			<HeaderMatcherSelector
				stage="response"
				headers={baseHeaders}
				matchers={[]}
				onChange={vi.fn()}
			/>,
		);
		const scrollContainer = screen.getByTestId('header-matcher-scroll');
		expect(scrollContainer.className).toMatch(/overflow-y-auto/);
		expect(scrollContainer.className).toMatch(/max-h-\[40vh\]/);
	});

	test('mostra contagem total de headers disponíveis', () => {
		render(
			<HeaderMatcherSelector
				stage="response"
				headers={baseHeaders}
				matchers={[]}
				onChange={vi.fn()}
			/>,
		);
		// baseHeaders tem 4 entradas (2 request + 2 response)
		expect(screen.getByTestId('header-matcher-count')).toHaveTextContent('4 disponíveis');
	});

	test('contagem reflete headers marcados', () => {
		const matchers: Matcher[] = [
			{
				type: 'header',
				enabled: true,
				headerType: 'response',
				name: 'content-type',
				value: 'application/json',
			},
		];
		render(
			<HeaderMatcherSelector
				stage="response"
				headers={baseHeaders}
				matchers={matchers}
				onChange={vi.fn()}
			/>,
		);
		expect(screen.getByTestId('header-matcher-count')).toHaveTextContent('1 marcado de 4');
	});

	test('no stage Request só oferece headers da request, mantendo o de resposta já marcado', () => {
		const selected: Matcher[] = [
			{
				type: 'header',
				enabled: true,
				headerType: 'response',
				name: 'cache-control',
				value: 'no-cache',
			},
		];
		render(
			<HeaderMatcherSelector
				stage="request"
				headers={baseHeaders}
				matchers={selected}
				onChange={vi.fn()}
			/>,
		);
		expect(screen.getByText('accept')).toBeInTheDocument();
		expect(screen.getByText('cache-control')).toBeInTheDocument();
		expect(screen.queryByText('content-type')).not.toBeInTheDocument();
	});
});
