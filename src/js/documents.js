import { loadApiCollections, request } from './api';
import { invalidateAssistantPreview } from './assistant-preview';
import { paths } from './endpoints';
import { drawIcons } from './icons';
import { showAuth, toast } from './chrome';
import { escapeHtml, formatWhen } from './format';
import { render } from './views';
import { apiBase, apiMode, can, clearSession, documents, readSession } from './store';

export function findDocument(id) { return documents.find((doc) => doc.id === id); }
export function closeDocumentMenu() { document.querySelector('[data-document-menu-panel]')?.remove(); }
function isWordDocument(doc, fileName = '', contentType = '') {
	const name = String(fileName || doc?.currentVersion?.fileName || doc?.title || '').toLowerCase();
	const mime = String(contentType || doc?.mimeType || '').toLowerCase();
	return doc?.type === 'DOC' || doc?.type === 'DOCX' || /\.(docx?|rtf)$/i.test(name) || mime.includes('word') || mime.includes('officedocument.wordprocessingml');
}

export function openDocumentMenu(button, documentId) {
	closeDocumentMenu();
	const doc = findDocument(documentId);
	if (!doc) return;
	const previewLabel = isWordDocument(doc) ? 'Vista previa' : 'Ver en PDF';
	const actions = [
		['text', 'Ver texto'],
		['pdf', previewLabel],
		['download', 'Descargar'],
		['versions', 'Ver versiones'],
	];
	if (can('documents.write')) actions.push(['edit', 'Editar datos'], ['version', 'Nueva versión'], ['archive', 'Eliminar']);
	if (can('documents.process')) actions.push(['ocr', 'Volver a extraer texto']);
	const menu = document.createElement('div');
	menu.className = 'row-menu';
	menu.setAttribute('role', 'menu');
	menu.dataset.documentMenuPanel = documentId;
	menu.innerHTML = actions.map(([action, label]) => `<button type="button" role="menuitem" class="${action === 'archive' ? 'is-danger' : ''}" data-document-action="${action}" data-document-id="${escapeHtml(documentId)}">${escapeHtml(label)}</button>`).join('');
	document.body.append(menu);
	const rect = button.getBoundingClientRect();
	const top = rect.bottom + menu.offsetHeight + 8 > window.innerHeight ? Math.max(8, rect.top - menu.offsetHeight - 6) : rect.bottom + 6;
	menu.style.top = `${top}px`;
	menu.style.left = `${Math.max(8, Math.min(rect.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8))}px`;
}
export async function downloadDocument(doc, version) {
	if (apiMode === 'demo') return toast('En el modo de demostración no hay un archivo real para descargar.');
	const versionId = version?.id || doc.currentVersion?.id;
	if (!versionId) return toast('Este documento todavía no tiene una versión descargable.');
	const token = readSession()?.accessToken;
	const response = await fetch(`${apiBase}${paths.download(doc.id, versionId)}`, { headers: { Accept: '*/*', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
	if (response.status === 401) { clearSession(); showAuth(true); return; }
	if (!response.ok) return toast('No se pudo descargar el documento.');
	const blob = await response.blob();
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = version?.fileName || doc.currentVersion?.fileName || doc.title;
	document.body.append(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
}
export function fillDocumentForm(id, doc) {
	const dialog = document.getElementById(id);
	dialog.querySelector('[name=documentId]').value = doc.id;
	dialog.querySelector('[data-document-label]').textContent = doc.title;
	drawIcons(dialog);
	return dialog;
}
export async function showDocumentText(doc) {
	const dialog = document.getElementById('document-text-modal');
	const body = dialog.querySelector('[data-extracted-text]');
	dialog.querySelector('[data-document-label]').textContent = doc.title;
	body.textContent = 'Cargando texto extraído…';
	if (!dialog.open) dialog.showModal();
	if (apiMode === 'demo') {
		body.textContent = 'En el modo de demostración no hay texto extraído de un archivo real.';
		return;
	}
	const versionId = doc.currentVersion?.id;
	if (!versionId) {
		body.textContent = 'Este documento todavía no tiene una versión con texto.';
		return;
	}
	try {
		const response = await request(paths.versionText(doc.id, versionId));
		const text = String(response?.data?.text ?? response?.text ?? '').trim();
		body.textContent = text || 'Todavía no hay texto extraído. Si acabas de cargarlo, espera un momento o pulsa “Volver a extraer texto”.';
	} catch {
		body.textContent = 'No se pudo cargar el texto extraído.';
	}
}
let pdfJsPromise = null;
let pdfSessionCounter = 0;
let activePdfCleanup = null;

async function loadPdfJs() {
	if (!pdfJsPromise) {
		pdfJsPromise = (async () => {
			const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
			pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('/pdf.worker.mjs', window.location.origin).href;
			return pdfjsLib;
		})().catch((error) => {
			pdfJsPromise = null;
			throw error;
		});
	}
	return pdfJsPromise;
}

export async function showDocumentPdf(doc, options = {}) {
	const dialog = document.getElementById('document-pdf-modal');
	const toolbar = dialog.querySelector('[data-pdf-toolbar]');
	const navGroup = dialog.querySelector('[data-pdf-nav]');
	const prevBtn = dialog.querySelector('[data-pdf-prev]');
	const nextBtn = dialog.querySelector('[data-pdf-next]');
	const pageInput = dialog.querySelector('[data-pdf-page-input]');
	const pageTotal = dialog.querySelector('[data-pdf-page-total]');
	const zoomOutBtn = dialog.querySelector('[data-pdf-zoom-out]');
	const zoomInBtn = dialog.querySelector('[data-pdf-zoom-in]');
	const zoomLabel = dialog.querySelector('[data-pdf-zoom-label]');
	const fitBtn = dialog.querySelector('[data-pdf-fit]');
	const downloadBtn = dialog.querySelector('[data-pdf-download]');
	const status = dialog.querySelector('[data-pdf-status]');
	const stage = dialog.querySelector('[data-pdf-stage]');
	const canvas = dialog.querySelector('[data-pdf-canvas]');
	const frame = dialog.querySelector('[data-pdf-frame]');
	const image = dialog.querySelector('[data-pdf-image]');
	const textView = dialog.querySelector('[data-pdf-text]');

	if (activePdfCleanup) {
		activePdfCleanup();
		activePdfCleanup = null;
	}
	const sessionId = ++pdfSessionCounter;

	const viewerTitle = dialog.querySelector('[data-viewer-title]');
	const isWordInitial = isWordDocument(doc, options.fileName);
	if (viewerTitle) viewerTitle.textContent = isWordInitial ? 'Vista previa Word' : 'Vista PDF';
	dialog.querySelector('[data-document-label]').textContent = doc.title;
	toolbar.hidden = true;
	stage.hidden = true;
	canvas.hidden = true;
	if (frame) {
		frame.hidden = true;
		frame.removeAttribute('src');
	}
	image.hidden = true;
	image.removeAttribute('src');
	textView.hidden = true;
	textView.textContent = '';
	status.hidden = false;
	status.textContent = isWordInitial ? 'Cargando documento Word…' : 'Cargando PDF…';
	drawIcons(dialog);
	if (!dialog.open) dialog.showModal();

	const requestedPage = Math.max(1, Number(options.page) || 1);
	if (apiMode === 'demo') {
		status.textContent = options.page > 0
			? `En el modo de demostración no hay un archivo real. La fuente corresponde a la página ${requestedPage}.`
			: 'En el modo de demostración no hay un archivo real para mostrar.';
		return;
	}

	const versionId = options.versionId || doc.currentVersion?.id;
	if (!versionId) {
		status.textContent = 'Este documento todavía no tiene una versión descargable.';
		return;
	}

	const versionMeta = {
		id: versionId,
		fileName: options.fileName || doc.currentVersion?.fileName || `${doc.title}${isWordInitial ? '.docx' : '.pdf'}`,
	};
	downloadBtn.onclick = () => downloadDocument(doc, versionMeta);

	if (isWordInitial) {
		try {
			const textPayload = await request(paths.versionText(doc.id, versionId));
			if (sessionId !== pdfSessionCounter) return;
			const extracted = String(textPayload?.data?.text ?? textPayload?.text ?? '').trim();
			textView.textContent = extracted || 'No se pudo extraer texto de este archivo Word. Usa el botón Descargar para abrirlo en Microsoft Word.';
			textView.hidden = false;
			navGroup.hidden = true;
			zoomOutBtn.hidden = true;
			zoomInBtn.hidden = true;
			zoomLabel.hidden = true;
			fitBtn.hidden = true;
			toolbar.hidden = false;
			stage.hidden = false;
			status.hidden = true;
		} catch {
			if (sessionId !== pdfSessionCounter) return;
			status.textContent = 'No se pudo cargar la vista previa del documento Word. Usa el botón Descargar.';
			navGroup.hidden = true;
			zoomOutBtn.hidden = true;
			zoomInBtn.hidden = true;
			zoomLabel.hidden = true;
			fitBtn.hidden = true;
			toolbar.hidden = false;
		}
		return;
	}

	const token = readSession()?.accessToken;
	try {
		const response = await fetch(`${apiBase}${paths.download(doc.id, versionId)}`, {
			headers: { Accept: '*/*', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
		});
		if (sessionId !== pdfSessionCounter) return;
		if (response.status === 401) { clearSession(); showAuth(true); return; }
		if (!response.ok) {
			status.textContent = 'No se pudo abrir el documento.';
			return;
		}

		const contentType = (response.headers.get('content-type') || doc.mimeType || '').toLowerCase();
		const fileName = versionMeta.fileName.toLowerCase();
		const isWord = isWordDocument(doc, fileName, contentType);
		const isImage = !isWord && (contentType.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp)$/.test(fileName));
		const isText = !isWord && (contentType.startsWith('text/') || /\.(txt|md|csv|json|xml|log)$/.test(fileName));
		const isPdf = !isWord && (contentType.includes('pdf') || fileName.endsWith('.pdf') || (!isImage && !isText));

		if (isWord) {
			if (viewerTitle) viewerTitle.textContent = 'Vista previa Word';
			try {
				const textPayload = await request(paths.versionText(doc.id, versionId));
				if (sessionId !== pdfSessionCounter) return;
				const extracted = String(textPayload?.data?.text ?? textPayload?.text ?? '').trim();
				textView.textContent = extracted || 'Este documento Word no tiene texto extraído. Usa el botón Descargar para abrirlo.';
				textView.hidden = false;
				stage.hidden = false;
				status.hidden = true;
			} catch {
				status.textContent = 'Usa el botón Descargar para abrir este archivo Word.';
			}
			navGroup.hidden = true;
			zoomOutBtn.hidden = true;
			zoomInBtn.hidden = true;
			zoomLabel.hidden = true;
			fitBtn.hidden = true;
			toolbar.hidden = false;
			return;
		}

		if (isImage) {
			if (viewerTitle) viewerTitle.textContent = 'Vista de imagen';
			const blob = await response.blob();
			if (sessionId !== pdfSessionCounter) return;
			const objectUrl = URL.createObjectURL(blob);
			image.src = objectUrl;
			image.hidden = false;
			navGroup.hidden = true;
			zoomOutBtn.hidden = true;
			zoomInBtn.hidden = true;
			zoomLabel.hidden = true;
			fitBtn.hidden = true;
			toolbar.hidden = false;
			stage.hidden = false;
			status.hidden = true;
			const cleanup = () => {
				URL.revokeObjectURL(objectUrl);
				image.removeAttribute('src');
				dialog.removeEventListener('close', cleanup);
			};
			activePdfCleanup = cleanup;
			dialog.addEventListener('close', cleanup);
			return;
		}

		if (isText) {
			if (viewerTitle) viewerTitle.textContent = 'Vista de texto';
			const rawText = await response.text();
			if (sessionId !== pdfSessionCounter) return;
			textView.textContent = rawText || 'Archivo vacío.';
			textView.hidden = false;
			navGroup.hidden = true;
			zoomOutBtn.hidden = true;
			zoomInBtn.hidden = true;
			zoomLabel.hidden = true;
			fitBtn.hidden = true;
			toolbar.hidden = false;
			stage.hidden = false;
			status.hidden = true;
			return;
		}

		if (!isPdf) {
			status.textContent = 'Este formato no tiene vista previa directa. Usa el botón Descargar.';
			navGroup.hidden = true;
			zoomOutBtn.hidden = true;
			zoomInBtn.hidden = true;
			zoomLabel.hidden = true;
			fitBtn.hidden = true;
			toolbar.hidden = false;
			return;
		}

		const buffer = await response.arrayBuffer();
		if (sessionId !== pdfSessionCounter) return;
		const fallbackBytes = buffer.slice(0);
		let loadingTask = null;
		let pdfDoc = null;
		const destroyPdf = () => {
			try {
				if (loadingTask && typeof loadingTask.destroy === 'function') {
					loadingTask.destroy().catch(() => {});
				} else if (pdfDoc && typeof pdfDoc.destroy === 'function') {
					pdfDoc.destroy().catch(() => {});
				}
			} catch { /* ignore */ }
		};
		try {
			const pdfjsLib = await loadPdfJs();
			if (sessionId !== pdfSessionCounter) return;

			const origin = window.location.origin;
			loadingTask = pdfjsLib.getDocument({
				data: new Uint8Array(buffer),
				cMapUrl: new URL('/pdfjs/cmaps/', origin).href,
				cMapPacked: true,
				standardFontDataUrl: new URL('/pdfjs/standard_fonts/', origin).href,
				wasmUrl: new URL('/pdfjs/wasm/', origin).href,
				disableWorkerRendering: true,
				isEvalSupported: false,
			});
			pdfDoc = await loadingTask.promise;
		} catch (pdfJsError) {
			if (sessionId !== pdfSessionCounter) return;
			console.warn('[LegalCloud] PDF.js load failed:', pdfJsError);
			const isEmbedded = (() => {
				try { return window.self !== window.top; } catch { return true; }
			})();
			if (frame && !isEmbedded) {
				const pdfBlob = new Blob([fallbackBytes], { type: 'application/pdf' });
				const blobUrl = URL.createObjectURL(pdfBlob);
				frame.src = requestedPage > 1 ? `${blobUrl}#page=${requestedPage}` : blobUrl;
				frame.hidden = false;
				canvas.hidden = true;
				navGroup.hidden = true;
				zoomOutBtn.hidden = true;
				zoomInBtn.hidden = true;
				zoomLabel.hidden = true;
				fitBtn.hidden = true;
				toolbar.hidden = false;
				stage.hidden = false;
				status.hidden = true;
				const cleanup = () => {
					URL.revokeObjectURL(blobUrl);
					frame.removeAttribute('src');
					frame.hidden = true;
					dialog.removeEventListener('close', cleanup);
				};
				activePdfCleanup = cleanup;
				dialog.addEventListener('close', cleanup);
				return;
			}
			throw pdfJsError;
		}
		if (sessionId !== pdfSessionCounter || !dialog.open) {
			destroyPdf();
			return;
		}

		const totalPages = pdfDoc.numPages;
		let currentPage = Math.min(Math.max(1, requestedPage), totalPages);
		let currentScale = null;
		let renderTask = null;
		let destroyed = false;

		navGroup.hidden = false;
		zoomOutBtn.hidden = false;
		zoomInBtn.hidden = false;
		zoomLabel.hidden = false;
		fitBtn.hidden = false;
		toolbar.hidden = false;
		stage.hidden = false;
		canvas.hidden = false;
		status.hidden = true;

		pageInput.max = String(totalPages);
		pageTotal.textContent = `/ ${totalPages}`;

		const updateControls = () => {
			pageInput.value = String(currentPage);
			prevBtn.disabled = currentPage <= 1;
			nextBtn.disabled = currentPage >= totalPages;
			zoomLabel.textContent = `${Math.round((currentScale || 1) * 100)}%`;
		};

		const renderPage = async (pageNum, fitWidth = false) => {
			if (destroyed || sessionId !== pdfSessionCounter) return;
			currentPage = Math.min(Math.max(1, pageNum), totalPages);
			if (renderTask) {
				try { renderTask.cancel(); } catch { /* render anterior cancelado */ }
				renderTask = null;
			}
			try {
				const page = await pdfDoc.getPage(currentPage);
				if (destroyed || sessionId !== pdfSessionCounter) return;
				if (fitWidth || currentScale === null) {
					const baseViewport = page.getViewport({ scale: 1 });
					const availableWidth = Math.max(320, (stage.clientWidth || 860) - 40);
					currentScale = Math.min(1.8, Math.max(0.6, availableWidth / baseViewport.width));
				}
				updateControls();
				const dpr = Math.min(window.devicePixelRatio || 1, 2);
				const viewport = page.getViewport({ scale: currentScale * dpr });
				const cssViewport = page.getViewport({ scale: currentScale });
				canvas.width = Math.ceil(viewport.width);
				canvas.height = Math.ceil(viewport.height);
				canvas.style.width = `${Math.ceil(cssViewport.width)}px`;
				canvas.style.height = `${Math.ceil(cssViewport.height)}px`;
				const canvasContext = canvas.getContext('2d');
				const task = page.render({ canvasContext, canvas, viewport });
				renderTask = task;
				await task.promise;
				if (renderTask === task) renderTask = null;
				stage.scrollTop = 0;
			} catch (renderError) {
				if (renderError?.name === 'RenderingCancelledException') return;
				if (destroyed || sessionId !== pdfSessionCounter) return;
				console.error('[LegalCloud] PDF page render error:', renderError);
				stage.hidden = true;
				status.hidden = false;
				status.textContent = 'No se pudo renderizar esta página. Puedes usar el botón Descargar.';
			}
		};

		prevBtn.onclick = () => { if (currentPage > 1) renderPage(currentPage - 1); };
		nextBtn.onclick = () => { if (currentPage < totalPages) renderPage(currentPage + 1); };
		pageInput.onchange = () => {
			const target = Number.parseInt(pageInput.value, 10);
			if (Number.isFinite(target)) renderPage(target);
			else pageInput.value = String(currentPage);
		};
		zoomOutBtn.onclick = () => {
			currentScale = Math.max(0.5, Math.round(((currentScale || 1) - 0.15) * 100) / 100);
			renderPage(currentPage);
		};
		zoomInBtn.onclick = () => {
			currentScale = Math.min(3, Math.round(((currentScale || 1) + 0.15) * 100) / 100);
			renderPage(currentPage);
		};
		fitBtn.onclick = () => renderPage(currentPage, true);

		const onKeyDown = (event) => {
			if (!dialog.open || event.target === pageInput) return;
			if (event.key === 'ArrowLeft' && currentPage > 1) {
				event.preventDefault();
				renderPage(currentPage - 1);
			} else if (event.key === 'ArrowRight' && currentPage < totalPages) {
				event.preventDefault();
				renderPage(currentPage + 1);
			}
		};

		const cleanup = () => {
			if (destroyed) return;
			destroyed = true;
			dialog.removeEventListener('keydown', onKeyDown);
			dialog.removeEventListener('close', cleanup);
			prevBtn.onclick = null;
			nextBtn.onclick = null;
			pageInput.onchange = null;
			zoomOutBtn.onclick = null;
			zoomInBtn.onclick = null;
			fitBtn.onclick = null;
			downloadBtn.onclick = null;
			if (renderTask) {
				try { renderTask.cancel(); } catch { /* ignore */ }
				renderTask = null;
			}
			const ctx = canvas.getContext('2d');
			if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
			destroyPdf();
		};

		activePdfCleanup = cleanup;
		dialog.addEventListener('keydown', onKeyDown);
		dialog.addEventListener('close', cleanup);

		await renderPage(currentPage, true);
	} catch (error) {
		if (sessionId !== pdfSessionCounter) return;
		console.error('[LegalCloud] PDF preview error:', error);
		navGroup.hidden = true;
		zoomOutBtn.hidden = true;
		zoomInBtn.hidden = true;
		zoomLabel.hidden = true;
		fitBtn.hidden = true;
		toolbar.hidden = false;
		stage.hidden = true;
		status.hidden = false;
		status.textContent = 'No se pudo mostrar el PDF en línea. Puedes descargarlo con el botón Descargar.';
	}
}
export async function showDocumentVersions(doc) {
	const dialog = document.getElementById('document-versions-modal');
	const list = dialog.querySelector('[data-version-list]');
	dialog.querySelector('[data-document-label]').textContent = doc.title;
	list.innerHTML = '<div class="empty-state">Cargando versiones…</div>';
	if (!dialog.open) dialog.showModal();
	let versions = [];
	if (apiMode === 'demo') versions = [{ id: 'demo', versionNumber: doc.currentVersion?.versionNumber || 1, fileName: `${doc.title}.${(doc.type || 'pdf').toLowerCase()}`, changeNote: null, createdAt: doc.date }];
	else {
		try { versions = (await request(paths.versions(doc.id))).data || []; }
		catch { list.innerHTML = '<div class="empty-state">No se pudieron cargar las versiones.</div>'; return; }
	}
	const currentId = doc.currentVersion?.id;
	list.innerHTML = versions.length ? versions.map((version) => {
		const current = version.id === currentId;
		const restore = can('documents.write') && !current && version.id !== 'demo' ? `<button class="button button-quiet" type="button" data-document-action="restore" data-document-id="${escapeHtml(doc.id)}" data-version-id="${escapeHtml(version.id)}">Restaurar</button>` : '';
		return `<div class="version-row"><span><strong>Versión ${escapeHtml(version.versionNumber)}${current ? ' · Vigente' : ''}</strong><small>${escapeHtml(version.fileName || 'Archivo')} · ${escapeHtml(version.changeNote || formatWhen(version.createdAt))}</small></span><span class="version-actions"><button class="button button-quiet" type="button" data-document-action="download" data-document-id="${escapeHtml(doc.id)}" data-version-id="${escapeHtml(version.id)}" data-file-name="${escapeHtml(version.fileName || '')}">Descargar</button>${restore}</span></div>`;
	}).join('') : '<div class="empty-state">Este documento no tiene versiones.</div>';
}
export async function runDocumentAction(action, documentId, versionId) {
	const doc = findDocument(documentId);
	if (!doc) return toast('El documento ya no está en la lista.');
	if (action === 'download') {
		const trigger = document.querySelector(`[data-document-action="download"][data-version-id="${CSS.escape(versionId || '')}"]`);
		const version = versionId && versionId !== 'demo' ? { id: versionId, fileName: trigger?.dataset.fileName || doc.currentVersion?.fileName } : null;
		return downloadDocument(doc, version);
	}
	if (action === 'versions') return showDocumentVersions(doc);
	if (action === 'restore') {
		if (!can('documents.write')) return toast('Tu rol puede consultar documentos, no modificarlos.');
		if (apiMode === 'demo') return toast('En el modo de demostración las versiones son de ejemplo.');
		try {
			await request(paths.restoreVersion(doc.id, versionId), { method: 'POST' });
			toast('Versión restaurada. Esa pasa a ser la vigente.');
			await loadApiCollections();
			const fresh = findDocument(documentId);
			if (fresh) showDocumentVersions(fresh);
		} catch {
			toast('No se pudo restaurar la versión.');
		}
		return;
	}
	if (action === 'text') return showDocumentText(doc);
	if (action === 'pdf') return showDocumentPdf(doc);
	if (action === 'ocr') {
		if (!can('documents.process')) return toast('Tu rol puede consultar documentos, no procesarlos.');
	} else if (!can('documents.write')) return toast('Tu rol puede consultar documentos, no modificarlos.');
	if (action === 'edit') {
		const dialog = fillDocumentForm('document-edit-modal', doc);
		dialog.querySelector('[name=title]').value = doc.title || '';
		dialog.querySelector('[name=description]').value = doc.description || '';
		dialog.showModal();
		return;
	}
	if (action === 'version') { fillDocumentForm('document-version-modal', doc).showModal(); return; }
	if (action === 'ocr') {
		if (apiMode === 'demo') { doc.status = 'processing'; render(); return toast('La extracción de texto quedó en cola.'); }
		const ocrButtons = Array.from(document.querySelectorAll(`[data-document-action="ocr"][data-document-id="${CSS.escape(doc.id)}"]`));
		if (ocrButtons.some((btn) => btn.disabled)) return;
		const previousLabels = ocrButtons.map((btn) => btn.textContent);
		ocrButtons.forEach((btn) => { btn.disabled = true; btn.textContent = 'Extrayendo texto (OCR)…'; });
		try {
			const versionId = doc.currentVersion?.id;
			if (!versionId) return toast('Este documento no tiene una versión para procesar.');
			toast('Extrayendo texto del documento (OCR)…');
			const payload = await request(paths.process(doc.id, versionId), { method: 'POST' });
			const job = payload?.data || payload;
			invalidateAssistantPreview();
			await loadApiCollections();
			if (job?.status === 'failed') {
				toast(job.message || 'No se pudo extraer texto legible del documento.');
			} else {
				toast(job?.message || 'Texto extraído correctamente.');
			}
		}
		catch (err) {
			toast(err instanceof Error && err.message ? err.message : 'No se pudo ejecutar la extracción de texto.');
		}
		finally {
			ocrButtons.forEach((btn, idx) => {
				if (btn.isConnected) {
					btn.disabled = false;
					btn.textContent = previousLabels[idx] || 'Extraer texto ahora (OCR)';
				}
			});
		}
		return;
	}
	if (action === 'archive') {
		if (!window.confirm(`¿Eliminar “${doc.title}”? Dejará de aparecer en la biblioteca.`)) return;
		if (apiMode === 'demo') { documents.splice(documents.indexOf(doc), 1); render(); return toast('Documento eliminado.'); }
		try { await request(paths.archive(doc.id), { method: 'POST' }); toast('Documento eliminado.'); await loadApiCollections(); }
		catch { toast('No se pudo eliminar el documento.'); }
	}
}
