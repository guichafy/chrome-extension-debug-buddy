import type { Protocol } from 'devtools-protocol';
import type { ConsoleArgPreview } from './types';

type Preview = NonNullable<ConsoleArgPreview['preview']>;
type PreviewProperty = Preview['properties'][number];

// `null`, `undefined`, `NaN` e `-0` chegam do CDP sem `description`: cada um tem o
// valor em um campo diferente.
function describeRemoteObject(obj: Protocol.Runtime.RemoteObject): string {
	if (obj.description !== undefined) return obj.description;
	if (obj.unserializableValue !== undefined) return obj.unserializableValue;
	if (obj.type === 'undefined') return 'undefined';
	if ('value' in obj) return String(obj.value);
	return obj.className ?? obj.type;
}

export function toArgPreview(obj: Protocol.Runtime.RemoteObject): ConsoleArgPreview {
	return {
		type: obj.subtype === 'null' ? 'null' : (obj.type as ConsoleArgPreview['type']),
		description: describeRemoteObject(obj),
		...(obj.preview
			? {
					preview: {
						properties: obj.preview.properties.map((p) => ({
							name: p.name,
							type: p.subtype === 'null' ? 'null' : p.type,
							value: p.value,
						})),
						// Entradas de Map/Set não são gravadas: há conteúdo que não aparece aqui.
						overflow: obj.preview.overflow || Boolean(obj.preview.entries?.length),
					},
				}
			: {}),
	};
}

// O preview do CDP tem um nível só e abrevia strings longas com `…`.
function isPropertyComplete({ type, value }: PreviewProperty): boolean {
	if (type === 'object' || type === 'function' || type === 'accessor') return false;
	return value !== undefined && !value.includes('…');
}

/** O que foi gravado identifica o valor por inteiro, sem partes omitidas. */
export function isFullyDescribed({ type, preview }: ConsoleArgPreview): boolean {
	if (type !== 'object') return true;
	return preview !== undefined && !preview.overflow && preview.properties.every(isPropertyComplete);
}

function formatProperty({ type, value }: PreviewProperty): string {
	if (type === 'string') return JSON.stringify(value ?? '');
	if (type === 'function') return 'ƒ';
	return value ?? type;
}

// ATENÇÃO: `viewerTemplate.ts` tem uma cópia desta função para o viewer.html
// exportado, que não importa módulos. O teste do viewer compara as duas.
/** Texto de um argumento como o console do Chrome o resumiria. */
export function formatConsoleArg({ description, preview }: ConsoleArgPreview): string {
	// Erros trazem a pilha na descrição; o preview só a repetiria.
	if (!preview || description.includes('\n')) return description;
	const isArray = /^Array\(\d+\)$/.test(description);
	const items = preview.properties.map((p) =>
		isArray ? formatProperty(p) : `${p.name}: ${formatProperty(p)}`,
	);
	if (preview.overflow) items.push('…');
	if (isArray) return `[${items.join(', ')}]`;
	if (description === 'Object') return `{${items.join(', ')}}`;
	return items.length > 0 ? `${description} {${items.join(', ')}}` : description;
}

/** Mensagem de `Runtime.exceptionThrown`, inclusive para `throw` de não-Error. */
export function describeException(details: Protocol.Runtime.ExceptionDetails): string {
	const { exception, text } = details;
	if (!exception) return text;
	if (exception.subtype === 'error') return describeRemoteObject(exception);
	return `${text} ${formatConsoleArg(toArgPreview(exception))}`;
}
