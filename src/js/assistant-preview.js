import { request } from './api';
import { paths } from './endpoints';
import { escapeHtml } from './format';
import { apiMode, can, state } from './store';

let previewRequestId = 0;
let loadedPreviewKey = '';

export function invalidateAssistantPreview() {
	loadedPreviewKey = '';
}

function paintPreviewBody(html) {
	const body = document.querySelector('[data-assistant-preview-body]');
	if (body) body.innerHTML = html;
}

export async function refreshAssistantPreview(selectedDocument) {
	const requestId = ++previewRequestId;
	if (!selectedDocument) {
		loadedPreviewKey = '';
		state.assistantPreviewText = '';
		state.assistantPreviewStatus = 'idle';
		return;
	}

	if (apiMode === 'demo') {
		state.assistantPreviewStatus = 'ready';
		state.assistantPreviewText = [
			`DOCUMENTO: ${selectedDocument.title}`,
			`EXPEDIENTE: ${selectedDocument.caseName || selectedDocument.caseId || '—'}`,
			'',
			'Imputado: Juan Pérez Rojas',
			'Agraviado: María Elena Quispe',
			'',
			'DECISIÓN FINAL',
			'PRIMERA DISPOSICIÓN: Tener por formulada la denuncia y continuar la investigación.',
			'SEGUNDA DISPOSICIÓN: Notificar a las partes.',
			'TERCERA DISPOSICIÓN: Archivar copias en el expediente.',
			'',
			'Este es un texto de demostración para la vista previa del asistente.',
		].join('\n');
		paintPreviewBody(`<pre class="preview-text" data-assistant-preview-text>${escapeHtml(state.assistantPreviewText)}</pre>`);
		return;
	}

	const versionId = selectedDocument.currentVersion?.id;
	if (!versionId) {
		loadedPreviewKey = '';
		state.assistantPreviewStatus = 'ready';
		state.assistantPreviewText = '';
		paintPreviewBody('<div class="preview-empty"><p>Este documento todavía no tiene una versión con texto.</p></div>');
		return;
	}

	const cacheKey = `${selectedDocument.id}:${versionId}`;
	if (loadedPreviewKey === cacheKey && state.assistantPreviewStatus === 'ready' && state.assistantPreviewText) {
		return;
	}

	state.assistantPreviewStatus = 'loading';
	paintPreviewBody('<div class="preview-empty"><p>Cargando texto extraído…</p></div>');

	try {
		const response = await request(paths.versionText(selectedDocument.id, versionId));
		if (requestId !== previewRequestId || state.assistantDocumentId !== selectedDocument.id) return;
		const text = String(response?.data?.text ?? response?.text ?? '').trim();
		loadedPreviewKey = text ? cacheKey : '';
		state.assistantPreviewStatus = 'ready';
		state.assistantPreviewText = text;
		const retryOcrBtn = can('documents.process')
			? `<button class="button button-quiet" type="button" data-document-action="ocr" data-document-id="${escapeHtml(selectedDocument.id)}">Extraer texto ahora (OCR)</button>`
			: '';
		paintPreviewBody(text
			? `<pre class="preview-text" data-assistant-preview-text>${escapeHtml(text)}</pre>`
			: `<div class="preview-empty"><p>Este documento todavía no tiene texto extraído. Al consultarlo, el asistente extraerá el texto automáticamente.</p>${retryOcrBtn}</div>`);
	} catch {
		if (requestId !== previewRequestId || state.assistantDocumentId !== selectedDocument.id) return;
		loadedPreviewKey = '';
		state.assistantPreviewStatus = 'error';
		state.assistantPreviewText = '';
		paintPreviewBody('<div class="preview-empty"><p>No se pudo cargar el texto extraído.</p></div>');
	}
}
