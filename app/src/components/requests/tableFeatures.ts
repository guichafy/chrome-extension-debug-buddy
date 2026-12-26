import {
	columnFilteringFeature,
	columnSizingFeature,
	columnVisibilityFeature,
	createFilteredRowModel,
	createPaginatedRowModel,
	createSortedRowModel,
	filterFn_arrIncludes,
	filterFn_equals,
	filterFn_inDateRange,
	filterFn_inNumberRange,
	filterFn_includesString,
	filterFn_weakEquals,
	rowPaginationFeature,
	rowSelectionFeature,
	rowSortingFeature,
	sortFn_alphanumeric,
	sortFn_basic,
	sortFn_datetime,
	sortFn_text,
	tableFeatures,
} from '@tanstack/react-table';
import { getStableFlatCoreRowModel } from './flatRequestRowModels';

/**
 * Recursos do TanStack Table usados pela tabela de requests. Precisa ficar em
 * escopo de módulo: `useTable` lê os recursos uma vez, ao construir a tabela.
 * As factories de row model rodam uma vez por tabela, então o cache de linhas
 * de `getStableFlatCoreRowModel` não é compartilhado entre instâncias.
 *
 * `filterFns`/`sortFns` registram tudo que o modo `'auto'` pode resolver. Sem o
 * registro, a biblioteca ignora o filtro ou troca a ordenação sem erro.
 */
export const requestTableFeatures = tableFeatures({
	columnFilteringFeature,
	columnSizingFeature,
	columnVisibilityFeature,
	rowPaginationFeature,
	rowSelectionFeature,
	rowSortingFeature,
	coreRowModel: getStableFlatCoreRowModel(),
	filteredRowModel: createFilteredRowModel(),
	sortedRowModel: createSortedRowModel(),
	paginatedRowModel: createPaginatedRowModel(),
	filterFns: {
		arrIncludes: filterFn_arrIncludes,
		equals: filterFn_equals,
		inDateRange: filterFn_inDateRange,
		inNumberRange: filterFn_inNumberRange,
		includesString: filterFn_includesString,
		weakEquals: filterFn_weakEquals,
	},
	sortFns: {
		alphanumeric: sortFn_alphanumeric,
		basic: sortFn_basic,
		datetime: sortFn_datetime,
		text: sortFn_text,
	},
});

export type RequestTableFeatures = typeof requestTableFeatures;
