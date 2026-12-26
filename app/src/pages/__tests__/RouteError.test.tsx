import { render, screen } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { expect, test, vi } from 'vitest';
import { RouteError } from '../RouteError';

const Broken = () => {
	throw new Error('pattern ausente');
};

test('uma tela que falha mostra o erro e mantém o layout', async () => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	const router = createMemoryRouter([
		{
			path: '/',
			element: (
				<>
					<nav>menu</nav>
					<Outlet />
				</>
			),
			children: [
				{ errorElement: <RouteError />, children: [{ index: true, element: <Broken /> }] },
			],
		},
	]);
	render(<RouterProvider router={router} />);
	expect(await screen.findByTestId('route-error')).toHaveTextContent('pattern ausente');
	expect(screen.getByText('menu')).toBeInTheDocument();
});
