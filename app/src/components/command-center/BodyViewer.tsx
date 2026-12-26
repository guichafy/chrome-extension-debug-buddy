import { useTranslation } from 'react-i18next';
import React, { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { LucideIcon } from '@/components/ui/lucide-icon';
import type { BodyEncoding } from '@/domain/http';
import { formatJson } from '@/domain/jsonFormat';
import { cn } from '@/lib/utils';
import {
	capturedBodyBytes,
	detectBodyKind,
	formatByteSize,
	BODY_FORMAT_LIMIT,
	type BodyKind,
} from '@/lib/bodyDetection';

interface BodyViewerProps {
	body: string | undefined;
	mimeType?: string;
	/** Representação do corpo capturado; ausente em registros antigos. */
	bodyEncoding?: BodyEncoding;
	bodyUnavailableReason?: string;
	label?: string;
	/** Quando true, renderiza com altura maior (usado em response body principal). */
	expandedHeight?: boolean;
}

const ASCII_CHECK_LIMIT = 256;

function bodyToBlob(body: string, encoding: BodyEncoding | undefined, mimeType: string): Blob {
	return new Blob([capturedBodyBytes(body, encoding)], { type: mimeType });
}

function highlightJson(json: string): string {
	return json
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(
			/("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+\.?\d*(?:[eE][+-]?\d+)?/g,
			(match, str, colon, bool) => {
				if (str) {
					return colon
						? `<span class="text-blue-500 dark:text-blue-300">${str}</span>${colon}`
						: `<span class="text-emerald-600 dark:text-emerald-300">${str}</span>`;
				}
				if (bool) {
					return `<span class="text-violet-600 dark:text-violet-300">${match}</span>`;
				}
				return `<span class="text-amber-600 dark:text-amber-300">${match}</span>`;
			},
		);
}

export const BodyViewer = React.memo(function BodyViewer({
	body,
	mimeType,
	bodyEncoding,
	bodyUnavailableReason,
	label,
	expandedHeight = false,
}: BodyViewerProps) {
	const { t } = useTranslation('commandCenter');
	const kind = useMemo<BodyKind>(
		() => detectBodyKind(body, mimeType, bodyUnavailableReason, bodyEncoding),
		[body, mimeType, bodyUnavailableReason, bodyEncoding],
	);

	const [htmlMode, setHtmlMode] = useState<'preview' | 'source'>('preview');
	const [copyError, setCopyError] = useState<string | null>(null);

	const totalBytes = useMemo(
		() => (body ? capturedBodyBytes(body, bodyEncoding).length : 0),
		[body, bodyEncoding],
	);
	const showSize = body !== undefined && body !== '';

	const handleCopy = async () => {
		if (body === undefined) return;
		try {
			await navigator.clipboard.writeText(body);
			setCopyError(null);
		} catch (err) {
			setCopyError(
				t('bodyViewer.copyFailed', { error: err instanceof Error ? err.message : String(err) }),
			);
		}
	};

	const handleDownload = () => {
		if (body === undefined) return;
		const inferredMime = mimeType ?? 'application/octet-stream';
		const blob =
			bodyEncoding !== undefined || kind.kind === 'binary' || kind.kind === 'image'
				? bodyToBlob(body, bodyEncoding, inferredMime)
				: new Blob([body], { type: inferredMime });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		const ext = inferredMime.split('/')[1]?.split('+')[0] ?? 'bin';
		a.download = `response-body.${ext}`;
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
		URL.revokeObjectURL(url);
	};

	const containerHeight = expandedHeight ? 'max-h-[420px]' : 'max-h-[260px]';

	return (
		<div className="flex min-w-0 flex-col rounded-md border bg-muted/20">
			{/* Toolbar */}
			<div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs">
				{label && <span className="font-medium text-muted-foreground">{label}</span>}
				<span className="inline-flex items-center gap-1 font-mono uppercase tracking-wide text-[10px] text-muted-foreground">
					{kind.kind}
				</span>
				{mimeType && (
					<Badge variant="outline" className="h-5 px-1.5 font-mono text-[10px]">
						{mimeType}
					</Badge>
				)}
				{showSize && (
					<Badge variant="outline" className="h-5 px-1.5 font-mono text-[10px]">
						{formatByteSize(totalBytes)}
					</Badge>
				)}
				<div className="ml-auto flex items-center gap-1">
					{kind.kind === 'html' && body !== undefined && body.length <= BODY_FORMAT_LIMIT && (
						<Button
							type="button"
							size="sm"
							variant="ghost"
							className="h-6 gap-1 px-2 text-[11px]"
							onClick={() => setHtmlMode((m) => (m === 'preview' ? 'source' : 'preview'))}
						>
							<LucideIcon
								name={htmlMode === 'preview' ? 'file-json' : 'image'}
								className="h-3 w-3"
							/>
							{htmlMode === 'preview' ? t('bodyViewer.source') : t('bodyViewer.preview')}
						</Button>
					)}
					{body !== undefined && body !== '' && (
						<>
							<Button
								type="button"
								size="sm"
								variant="ghost"
								className="h-6 gap-1 px-2 text-[11px]"
								onClick={handleCopy}
								aria-label={t('bodyViewer.copyAriaLabel')}
							>
								<LucideIcon name="copy" className="h-3 w-3" />
								{t('bodyViewer.copy')}
							</Button>
							<Button
								type="button"
								size="sm"
								variant="ghost"
								className="h-6 gap-1 px-2 text-[11px]"
								onClick={handleDownload}
								aria-label={t('bodyViewer.downloadAriaLabel')}
							>
								<LucideIcon name="download" className="h-3 w-3" />
								{t('bodyViewer.download')}
							</Button>
						</>
					)}
				</div>
			</div>

			{copyError && (
				<p role="alert" className="p-3 text-xs text-destructive">
					{copyError}
				</p>
			)}
			{/* Conteúdo */}
			<div className={cn('min-w-0 overflow-auto', containerHeight)}>
				<BodyContent kind={kind} body={body} bodyEncoding={bodyEncoding} htmlMode={htmlMode} />
			</div>
		</div>
	);
});

const BodyContent = React.memo(function BodyContent({
	kind,
	body,
	bodyEncoding,
	htmlMode,
}: {
	kind: BodyKind;
	body: string | undefined;
	bodyEncoding: BodyEncoding | undefined;
	htmlMode: 'preview' | 'source';
}) {
	const { t, i18n } = useTranslation('commandCenter');
	if (kind.kind === 'empty') {
		return (
			<div className="p-4 text-xs text-muted-foreground">
				{kind.reason ?? t('bodyViewer.empty')}
			</div>
		);
	}

	if (body === undefined) return null;

	if (kind.kind === 'image') {
		return <BodyImage body={body} bodyEncoding={bodyEncoding} mimeType={kind.mimeType} />;
	}

	if (kind.kind !== 'binary' && body.length > BODY_FORMAT_LIMIT) {
		return <PagedBody body={body} />;
	}

	if (kind.kind === 'json') {
		return <JsonBody body={body} />;
	}

	if (kind.kind === 'html') {
		if (htmlMode === 'preview') {
			return (
				<iframe
					title={t('bodyViewer.htmlPreviewTitle')}
					sandbox=""
					srcDoc={body}
					className="h-[360px] w-full border-0 bg-background"
				/>
			);
		}
		return (
			<pre className="min-w-0 whitespace-pre-wrap break-all p-3 font-mono text-xs leading-relaxed">
				{body}
			</pre>
		);
	}

	if (kind.kind === 'binary') {
		return (
			<div className="p-3 font-mono text-xs leading-relaxed">
				<p className="mb-2 text-muted-foreground">
					{t('bodyViewer.binary', {
						total: kind.totalBytes.toLocaleString(i18n.language),
						shown: Math.min(kind.totalBytes, ASCII_CHECK_LIMIT),
					})}
				</p>
				<pre className="overflow-x-auto whitespace-pre">{kind.sampleHex}</pre>
			</div>
		);
	}

	// plain | xml | css | javascript
	return (
		<pre className="min-w-0 whitespace-pre-wrap break-all p-3 font-mono text-xs leading-relaxed">
			{body}
		</pre>
	);
});

function JsonBody({ body }: { body: string }) {
	const { t } = useTranslation('commandCenter');
	const formatted = useMemo(() => {
		try {
			return { html: highlightJson(formatJson(body)) };
		} catch (error) {
			return {
				error: t('bodyViewer.invalidJson', {
					message: error instanceof Error ? error.message : String(error),
				}),
			};
		}
	}, [body, t]);
	if (formatted.error !== undefined) {
		return (
			<>
				<p role="alert" className="p-3 text-xs text-destructive">
					{formatted.error}
				</p>
				<pre className="whitespace-pre-wrap break-all p-3 text-xs">{body}</pre>
			</>
		);
	}
	return (
		<pre
			className="min-w-0 whitespace-pre-wrap break-all p-3 font-mono text-xs leading-relaxed"
			// biome-ignore lint/security/noDangerouslySetInnerHtml: JSON escapado antes de aplicar spans
			dangerouslySetInnerHTML={{ __html: formatted.html }}
		/>
	);
}

// Limite em unidades UTF-16, como os offsets de String.slice. O texto completo
// continua disponível por blocos, Copiar e Download, sem alterar a captura.
const BODY_BLOCK_SIZE = 16_384;
function PagedBody({ body }: { body: string }) {
	const { t } = useTranslation('commandCenter');
	const [position, setPosition] = useState({ body, page: 0 });
	if (position.body !== body) setPosition({ body, page: 0 });
	const page = position.body === body ? position.page : 0;
	const count = Math.ceil(body.length / BODY_BLOCK_SIZE);
	return (
		<div>
			<p className="px-3 pt-3 text-xs text-muted-foreground">{t('bodyViewer.largeBody')}</p>
			<div className="flex items-center gap-2 p-3 text-xs">
				<Button
					type="button"
					size="sm"
					variant="outline"
					aria-label={t('bodyViewer.previousBlockAriaLabel')}
					disabled={page === 0}
					onClick={() => setPosition({ body, page: page - 1 })}
				>
					{t('bodyViewer.previousBlock')}
				</Button>
				<span aria-live="polite">{t('bodyViewer.block', { page: page + 1, total: count })}</span>
				<Button
					type="button"
					size="sm"
					variant="outline"
					aria-label={t('bodyViewer.nextBlockAriaLabel')}
					disabled={page + 1 === count}
					onClick={() => setPosition({ body, page: page + 1 })}
				>
					{t('bodyViewer.nextBlock')}
				</Button>
			</div>
			<pre className="min-w-0 whitespace-pre-wrap break-all p-3 font-mono text-xs leading-relaxed">
				{body.slice(page * BODY_BLOCK_SIZE, (page + 1) * BODY_BLOCK_SIZE)}
			</pre>
		</div>
	);
}

function BodyImage({
	body,
	bodyEncoding,
	mimeType,
}: {
	body: string;
	bodyEncoding: BodyEncoding | undefined;
	mimeType: string;
}) {
	const { t } = useTranslation('commandCenter');
	const [url, setUrl] = useState<string | null>(null);
	useEffect(() => {
		const next = URL.createObjectURL(bodyToBlob(body, bodyEncoding, mimeType));
		setUrl(next);
		return () => URL.revokeObjectURL(next);
	}, [body, bodyEncoding, mimeType]);
	return (
		<div
			className="flex min-h-[180px] items-center justify-center p-4"
			style={{
				backgroundImage:
					'linear-gradient(45deg, hsl(var(--muted)) 25%, transparent 25%), linear-gradient(-45deg, hsl(var(--muted)) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, hsl(var(--muted)) 75%), linear-gradient(-45deg, transparent 75%, hsl(var(--muted)) 75%)',
				backgroundSize: '16px 16px',
				backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0',
			}}
		>
			{url && (
				<img
					src={url}
					alt={t('bodyViewer.imageAlt')}
					className="max-h-[360px] max-w-full object-contain"
				/>
			)}
		</div>
	);
}
