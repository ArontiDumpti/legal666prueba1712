import { askAuditAi, downloadAuditExport, loadApiCollections, loadAuditPage, loadCaseDetail, loadCasePage, loadConversations, loadDocumentPage, loadNotificationPage, readPage, request, streamRequest, triggerPeriodicAuditSummary, webRequest } from './api';
import { caseIdFromPath, paths, viewFromPath, viewPaths } from './endpoints';
import { closeNavigation, paintChrome, showGate, showLanding, toast } from './chrome';
import { closeDocumentMenu, findDocument, openDocumentMenu, runDocumentAction, showDocumentPdf } from './documents';
import { invalidateAssistantPreview } from './assistant-preview';
import { drawIcons } from './icons';
import { escapeHtml, renderChatMarkdown } from './format';
import { render } from './views';
import {
    allowedViews, apiBase, apiMode, can, canCustomizeAppearance, cases, categories, clearSession, content, documents, findSubMatter, readSession, state, subMattersFor, users, viewNames, writeSession,
} from './store';
import { logOutFirebase, signInWithGoogle } from '../lib/firebase';
import { bindCheckout } from './checkout';

function syncCaseFormSubMatters(matterId, selectedSubMatter = '') {
	const subSelect = document.querySelector('[data-case-form-submatter]');
	const hint = document.querySelector('[data-case-form-submatter-hint]');
	if (!subSelect) return;
	const subs = subMattersFor(matterId);
	if (!matterId || !subs.length) {
		subSelect.innerHTML = '<option value="">Primero elige una categoría principal</option>';
		subSelect.value = '';
		subSelect.disabled = true;
		if (hint) { hint.textContent = ''; hint.hidden = true; }
		return;
	}
	subSelect.disabled = false;
	subSelect.innerHTML = `<option value="">Sin subcategoría</option>${subs.map((sub) => `<option value="${escapeHtml(sub.id)}">${escapeHtml(sub.name)}</option>`).join('')}`;
	subSelect.value = subs.some((sub) => sub.id === selectedSubMatter) ? selectedSubMatter : '';
	if (hint) {
		const current = findSubMatter(subSelect.value);
		hint.textContent = current ? current.description : '';
		hint.hidden = !current;
	}
}

function showAuthForm(which) {
	const login = document.querySelector('[data-login-form]');
	const register = document.querySelector('[data-register-form]');
	if (login) login.hidden = which === 'register';
	if (register) register.hidden = which !== 'register';
	showGate('login');
}
function goHome() {
	const home = state.user?.home || '/dashboard';
	const view = viewFromPath(home) || 'dashboard';
	state.view = allowedViews().includes(view) ? view : 'dashboard';
	const path = viewPaths[state.view] || '/dashboard';
	if (location.pathname !== path) history.replaceState({ view: state.view }, '', path);
}
function denyView() {
	toast('No tienes acceso a esa sección.');
	state.view = 'dashboard';
	history.replaceState({ view: 'dashboard' }, '', '/dashboard');
	closeNavigation();
	render();
}
let listReloadTimer;
async function runSearch(page = 1) {
	if (state.query.trim().length < 2) {
		state.searchHits = [];
		state.paging.search = { page: 1, lastPage: 1, total: 0 };
		toast('Escribe al menos dos caracteres.');
		render();
		return;
	}
	const body = { query: state.query, mode: state.searchMode || 'hybrid', page, perPage: 20 };
	if (state.categoryFilter && state.categoryFilter !== 'all') body.categoryId = state.categoryFilter;
	if (state.searchCaseId) body.caseId = state.searchCaseId;
	const response = await request(paths.searchApi, { method: 'POST', body: JSON.stringify(body) });
	state.searchHits = (response.data || []).map((hit) => ({
		...hit.document,
		caseName: cases.find((item) => item.id === hit.document?.caseId)?.title,
		excerpt: hit.excerpt,
		page: hit.page,
		score: hit.score,
		match: hit.match,
		highlights: hit.highlights || [],
	}));
	state.paging.search = readPage(response, page);
	render();
}
function reloadView(view) {
	if (apiMode === 'demo') return;
	if (view === 'cases' && state.selectedCaseId) return loadCaseDetail(state.selectedCaseId);
	if (view === 'cases') return loadCasePage();
	if (view === 'documents') return loadDocumentPage();
	if (view === 'audit') return loadAuditPage();
	if (view === 'notifications') return loadNotificationPage();
	if (view === 'assistant') return loadConversations().then(() => render()).catch(() => {});
}
function changeView(view, push = true, options = {}) {
	if (!viewNames[view] || !allowedViews().includes(view)) {
		if (viewNames[view]) denyView();
		return;
	}
	state.view = view;
	if (!options.keepFilters) {
		state.filter = 'all';
		state.matterFilter = 'all';
		state.subMatterFilter = 'all';
		if (view !== 'search' && view !== 'documents') state.categoryFilter = 'all';
		if (view !== 'search') { state.query = ''; state.searchHits = null; }
	}
	if (push && viewPaths[view] && location.pathname !== viewPaths[view]) history.pushState({ view }, '', viewPaths[view]);
	state.selectedCaseId = view === 'cases' ? caseIdFromPath() : '';
	if (state.selectedCaseId) prepareCaseView(state.selectedCaseId);
	else state.caseLoading = false;
	if (state.paging[view] && !state.selectedCaseId && view !== 'search') state.paging[view].page = 1;
	closeNavigation();
	render();
	reloadView(view);
	window.scrollTo({ top: 0, behavior: 'smooth' });
}
function prepareCaseView(id) {
	if (!id || apiMode === 'demo' || state.caseDetail?.id === id) {
		state.caseLoading = false;
		return;
	}
	state.caseDetail = null;
	state.caseDocuments = null;
	state.caseLoading = true;
}
function openCase(id) {
	if (!id) return;
	state.view = 'cases';
	prepareCaseView(id);
	state.selectedCaseId = id;
	const path = `/expedientes/${id}`;
	if (location.pathname !== path) history.pushState({ view: 'cases', caseId: id }, '', path);
	closeNavigation();
	render();
	if (apiMode !== 'demo') loadCaseDetail(id);
	window.scrollTo({ top: 0, behavior: 'smooth' });
}
function openDialog(id) {
	if (id === 'upload-modal') {
		document.querySelector('[data-case-select]').innerHTML = cases.map((item)=>`<option value="${escapeHtml(item.id)}">${escapeHtml(item.reference)} · ${escapeHtml(item.title)}</option>`).join('');
	}
	document.getElementById(id).showModal(); drawIcons(document.getElementById(id));
}
function scrollAssistantChat() {
	const historyEl = document.querySelector('[data-chat-history]');
	if (historyEl) historyEl.scrollTop = historyEl.scrollHeight;
}
function resetAssistantThread() {
	state.chat = [];
	state.conversationId = null;
	state.assistantBusy = false;
}
function lastUserQuestionBefore(index) {
	for (let i = index - 1; i >= 0; i -= 1) {
		if (state.chat[i]?.role === 'user') return state.chat[i].text;
	}
	return '';
}
async function copyAssistantAnswer(index) {
	const message = state.chat[index];
	if (!message || message.role !== 'assistant' || !message.text) return;
	try {
		await navigator.clipboard.writeText(message.text);
		toast('Respuesta copiada.');
	} catch {
		toast('No se pudo copiar la respuesta.');
	}
}
function exportAssistantAnswer(index) {
	const message = state.chat[index];
	if (!message || message.role !== 'assistant' || !message.text) return;
	const selectedCase = cases.find((item) => item.id === state.assistantCaseId);
	const blob = new Blob([
		`Análisis del expediente\n${selectedCase?.reference || ''} · ${selectedCase?.title || ''}\n\n${message.text}\n`,
	], { type: 'text/plain;charset=utf-8' });
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = `analisis-${selectedCase?.reference || 'carpeta'}.txt`;
	document.body.append(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
	toast('Respuesta exportada.');
}
async function regenerateAssistantAnswer(index) {
	const question = lastUserQuestionBefore(index);
	if (!question) return toast('No hay una pregunta previa para regenerar.');
	const userIndex = index > 0 && state.chat[index - 1]?.role === 'user' ? index - 1 : index;
	state.chat = state.chat.slice(0, userIndex);
	await ask(question);
}
function mapCitation(item, fallbackTitle) {
	return {
		reference: item.reference,
		documentId: item.documentId || '',
		versionId: item.versionId || '',
		title: item.title || fallbackTitle || 'Documento',
		page: item.page ?? null,
		detail: String(item.excerpt || item.detail || '').trim(),
	};
}
function assistantErrorText(error) {
	const message = String(error?.message || '').trim();
	if (message && !/^API \d+$/.test(message)) return message;
	return 'No se pudo completar la consulta.';
}
const localThreads = new Map();
function rememberLocalThread() {
	if (apiMode !== 'demo' || !state.conversationId) return;
	localThreads.set(state.conversationId, state.chat.map((message) => ({ ...message })));
}
async function ask(question) {
	if (!can('assistant.use')) return toast('Tu rol no tiene acceso al asistente.');
	const clean = question.trim(); if (!clean) return;
	if (state.assistantBusy) return;
	if (!state.assistantCaseId || !state.assistantDocumentId) return toast('Elige un expediente y un documento con texto extraído.');
	const selectedDocument = documents.find((doc) => doc.id === state.assistantDocumentId);
	state.assistantBusy = true;
	if (apiMode === 'demo' && !state.conversationId) {
		state.conversationId = `local-${Date.now()}`;
		state.conversations = [{ id: state.conversationId, title: clean.slice(0, 80) }, ...(state.conversations || [])];
	}
	state.chat.push({ role: 'user', text: clean }, { role: 'assistant', text: '', status: 'processing' });
	render();
	scrollAssistantChat();
	if (apiMode !== 'demo') {
		const pending = state.chat[state.chat.length - 1];
		try {
			if (!state.conversationId) {
				const conversation = await request(paths.conversations, {
					method: 'POST',
					body: JSON.stringify({
						title: clean.slice(0, 80),
						caseId: state.assistantCaseId,
						documentId: state.assistantDocumentId || null,
					}),
				});
				state.conversationId = conversation.data?.id || conversation.id;
			}
			let painted = false;
			let answer = null;
			const payloadBody = { question: clean, caseId: state.assistantCaseId, documentIds: [state.assistantDocumentId] };
			try {
				answer = await streamRequest(paths.messageStream(state.conversationId), payloadBody, (token) => {
					pending.text += token;
					pending.status = 'streaming';
					const node = document.querySelector(`[data-chat-index="${state.chat.length - 1}"] .chat-markdown`);
					if (!painted || !node) {
						painted = true;
						render();
						scrollAssistantChat();
						return;
					}
					node.innerHTML = renderChatMarkdown(pending.text);
					scrollAssistantChat();
				});
			} catch (streamError) {
				if (pending.text) throw streamError;
				const fallbackMessage = await request(paths.messages(state.conversationId), {
					method: 'POST',
					body: JSON.stringify(payloadBody),
				});
				answer = { message: fallbackMessage?.data || fallbackMessage };
			}
			if (!answer?.message?.content && !pending.text) {
				const fallbackMessage = await request(paths.messages(state.conversationId), {
					method: 'POST',
					body: JSON.stringify(payloadBody),
				});
				answer = { message: fallbackMessage?.data || fallbackMessage };
			}
			const message = answer?.message || {};
			pending.text = message.content || pending.text;
			pending.status = message.status || 'completed';
			pending.citations = (Array.isArray(message.citations) ? message.citations : [])
				.filter((item) => String(item.excerpt || item.title || item.documentId || '').trim() !== '')
				.map((item) => mapCitation(item, selectedDocument?.title));
		} catch (error) {
			const detail = assistantErrorText(error);
			pending.text = pending.text ? `${pending.text}\n\n${detail}` : detail;
			pending.status = 'failed';
		}
		state.assistantBusy = false;
		if (!state.assistantPreviewText) invalidateAssistantPreview();
		try { await loadConversations(); } catch { /* La respuesta ya está en el hilo. */ }
		render();
		scrollAssistantChat();
		return;
	}
	const demoText = /parte|contrat|arrend|demand/i.test(clean)
		? 'Según el texto extraído del documento:\nParte: Ana López\nContraparte: Luis Pérez'
		: /imputad|agraviad/i.test(clean)
		? 'Según el texto extraído del documento:\nImputado: Juan Pérez Rojas\nAgraviado: María Elena Quispe'
		: /resumen/i.test(clean)
			? 'Resumen del expediente:\n\nEl documento identifica a las partes, el plazo y la cláusula que se consulta.'
		: /decisi|disposici/i.test(clean)
			? 'Decisión:\n\nPrimera: Tener por presentado el escrito.\n\nSegunda: Notificar a las partes.\n\nTercera: Archivar copia en el expediente.'
			: 'En el modo de demostración el asistente responde con un ejemplo. En la API lee el texto extraído del documento que elijas.';
	const demoQuote = /parte|contrat|arrend|demand/i.test(clean)
		? 'Parte: Ana López\n\nContraparte: Luis Pérez'
		: /imputad|agraviad/i.test(clean)
		? 'Imputado: Juan Pérez Rojas\n\nAgraviado: María Elena Quispe'
		: /resumen/i.test(clean)
			? 'El plazo para contestar es de quince días hábiles contados desde la notificación.'
		: /decisi|disposici/i.test(clean)
			? 'PRIMERA: Tener por presentado el escrito.\n\nSEGUNDA: Notificar a las partes.\n\nTERCERA: Archivar copia en el expediente.'
			: 'Fragmento de ejemplo del texto extraído.';
	window.setTimeout(()=>{
		state.chat[state.chat.length-1]={role:'assistant',text:`${demoText} [S1]`,citations:[{reference:1,documentId:selectedDocument?.id || '',title:selectedDocument?.title || 'Documento de ejemplo',page:2,detail:demoQuote}],status:'completed'};
		rememberLocalThread();
		state.assistantBusy=false;
		render();
		scrollAssistantChat();
	},700);
}
async function openCitedDocument(button) {
	const documentId = button.dataset.documentId || '';
	const versionId = button.dataset.versionId || '';
	const page = Number(button.dataset.page) || 0;
	if (!documentId) return toast('Esta fuente no tiene un documento asociado.');
	let doc = documents.find((item) => item.id === documentId);
	if (!doc && apiMode !== 'demo') {
		try {
			const payload = await request(paths.document(documentId));
			if (payload.data) {
				doc = payload.data;
				documents.push(doc);
			}
		} catch (error) {
			return toast(assistantErrorText(error));
		}
	}
	if (!doc) return toast('No se pudo abrir el documento.');
	await showDocumentPdf(doc, { page, versionId });
}
async function openStoredConversation(id) {
	if (!id || state.assistantBusy) return;
	if (id === state.conversationId && state.chat.length > 0) return;
	if (apiMode === 'demo') {
		rememberLocalThread();
		state.conversationId = id;
		state.chat = (localThreads.get(id) || []).map((message) => ({ ...message }));
		render();
		return;
	}
	try {
		const payload = await request(paths.conversation(id));
		const data = payload.data || {};
		const rawMessages = Array.isArray(data.messages)
			? data.messages
			: Array.isArray(payload.messages)
				? payload.messages
				: [];
		state.conversationId = id;
		if (data.caseId) {
			state.assistantCaseId = data.caseId;
			state.assistantExpandedCases[data.caseId] = true;
		}
		state.chat = rawMessages.map((message) => ({
			role: message.role,
			text: message.content || '',
			status: message.status,
			citations: (message.citations || []).map((item) => mapCitation(item)),
		}));
		const cited = state.chat.flatMap((message) => message.citations || []).find((item) => item.documentId);
		const targetDocId = data.documentId || cited?.documentId || '';
		if (targetDocId) {
			state.assistantDocumentId = targetDocId;
			if (!documents.some((item) => item.id === targetDocId)) {
				try {
					const documentPayload = await request(paths.document(targetDocId));
					if (documentPayload.data) documents.push(documentPayload.data);
				} catch { /* El hilo se muestra aunque el archivo no esté en la biblioteca. */ }
			}
			const matchedDoc = documents.find((item) => item.id === targetDocId);
			if (matchedDoc?.caseId) {
				state.assistantCaseId = matchedDoc.caseId;
				state.assistantExpandedCases[matchedDoc.caseId] = true;
			}
		}
		render();
		scrollAssistantChat();
	} catch (error) {
		toast(assistantErrorText(error));
	}
}
async function deleteStoredConversation(id) {
	if (!id || state.assistantBusy) return;
	const title = (state.conversations || []).find((item) => item.id === id)?.title || 'esta conversación';
	if (!window.confirm(`¿Eliminar "${title}"? Esta acción no se puede deshacer.`)) return;
	if (apiMode === 'demo') {
		localThreads.delete(id);
		state.conversations = (state.conversations || []).filter((item) => item.id !== id);
		if (state.conversationId === id) resetAssistantThread();
		render();
		return;
	}
	try {
		await request(paths.conversation(id), { method: 'DELETE' });
		if (state.conversationId === id) resetAssistantThread();
		await loadConversations();
		render();
		toast('Conversación eliminada.');
	} catch (error) {
		toast(assistantErrorText(error));
	}
}
document.addEventListener('click',async(event)=>{
	const citation = event.target.closest('[data-citation-open]');
	if (citation) { await openCitedDocument(citation); return; }
	const deleteConversation = event.target.closest('[data-conversation-delete]');
	if (deleteConversation) { await deleteStoredConversation(deleteConversation.dataset.conversationDelete); return; }
	const openConversation = event.target.closest('[data-conversation-open]');
	if (openConversation) { await openStoredConversation(openConversation.dataset.conversationOpen); return; }
	const menuButton=event.target.closest('[data-document-menu]');
	if(menuButton){const id=menuButton.dataset.documentMenu;const open=document.querySelector('[data-document-menu-panel]');if(open?.dataset.documentMenuPanel===id)closeDocumentMenu();else openDocumentMenu(menuButton,id);return;}
	const documentAction=event.target.closest('[data-document-action]');
	if(documentAction){const {documentAction:action,documentId,versionId}=documentAction.dataset;closeDocumentMenu();await runDocumentAction(action,documentId,versionId);return;}
	if(!event.target.closest('[data-document-menu-panel]'))closeDocumentMenu();
	const subMatterJump=event.target.closest('[data-submatter-jump]');if(subMatterJump){state.matterFilter=subMatterJump.dataset.matterParent||'all';state.subMatterFilter=subMatterJump.dataset.submatterJump||'all';state.paging.cases.page=1;changeView('cases', true, { keepFilters: true });return;}
	const matterJump=event.target.closest('[data-matter-jump]');if(matterJump){state.matterFilter=matterJump.dataset.matterJump||'all';state.subMatterFilter='all';state.paging.cases.page=1;changeView('cases', true, { keepFilters: true });return;}
	const openCaseButton=event.target.closest('[data-open-case]');if(openCaseButton){openCase(openCaseButton.dataset.openCase);return;}
	const searchOpen=event.target.closest('[data-search-open]');if(searchOpen?.dataset.searchOpen){const id=searchOpen.dataset.searchOpen;closeDocumentMenu();if(!documents.some((doc)=>doc.id===id)){const hit=(state.searchHits||[]).find((item)=>item.id===id);if(hit)documents.push(hit);else if(apiMode!=='demo'){try{const payload=await request(paths.document(id));if(payload.data)documents.push(payload.data);}catch{return toast('No se pudo abrir el documento.');}}}runDocumentAction('text', id);return;}
	const pagerButton=event.target.closest('[data-page-key]');if(pagerButton && !pagerButton.disabled){const key=pagerButton.dataset.pageKey;const meta=state.paging[key];if(!meta)return;const next=pagerButton.dataset.pageDir==='next'?meta.page+1:meta.page-1;if(next<1||next>meta.lastPage)return;state.paging[key].page=next;if(key==='search')return runSearch(next);if(key==='cases')return loadCasePage();if(key==='documents')return loadDocumentPage();if(key==='audit')return loadAuditPage();if(key==='notifications')return loadNotificationPage();return;}
	const auditReset=event.target.closest('[data-audit-reset]');if(auditReset){state.auditActor='';state.auditAction='';state.auditResource='';state.auditCaseId='';state.auditFrom='';state.auditTo='';state.paging.audit.page=1;loadAuditPage();return;}
	const auditPrompt=event.target.closest('[data-audit-ai-prompt]');if(auditPrompt){askAuditAi(auditPrompt.dataset.auditAiPrompt||'');return;}
	const auditExportBtn=event.target.closest('[data-audit-export]');if(auditExportBtn){const fmt=auditExportBtn.dataset.auditExport||'xlsx';try{await downloadAuditExport(fmt);toast(fmt==='pdf'?'Reporte PDF descargado.':'Archivo Excel descargado.');}catch(err){toast(err?.message||'No se pudo exportar el registro de auditoría.');}return;}
	const auditPeriodicBtn=event.target.closest('[data-audit-periodic]');if(auditPeriodicBtn){await triggerPeriodicAuditSummary(auditPeriodicBtn.dataset.auditPeriodic||'daily');return;}
	const auditDismissPeriodic=event.target.closest('[data-audit-dismiss-periodic]');if(auditDismissPeriodic){state.auditPeriodicResult=null;render();return;}
	const auditJsonBtn=event.target.closest('[data-audit-toggle-json]');if(auditJsonBtn){const id=auditJsonBtn.dataset.auditToggleJson;state.auditExpandedIds={...(state.auditExpandedIds||{}),[id]:!state.auditExpandedIds?.[id]};render();return;}
	const nav=event.target.closest('[data-nav]');if(nav)return changeView(nav.dataset.nav);
	const action=event.target.closest('[data-action]')?.dataset.action;
	if(action==='delete-case'){const button=event.target.closest('[data-action="delete-case"]');if(!can('cases.write'))return toast('Tu rol puede consultar expedientes, no eliminarlos.');if(apiMode==='demo')return toast('En el modo de demostración los expedientes son de ejemplo.');const dialog=document.getElementById('delete-case-modal');dialog.dataset.caseId=button.dataset.caseId;dialog.querySelector('[data-delete-case-name]').textContent=button.dataset.caseTitle||'este expediente';const phrase=dialog.querySelector('[data-delete-case-phrase]');phrase.value='';dialog.querySelector('[data-delete-case-submit]').disabled=true;dialog.showModal();drawIcons(dialog);phrase.focus();return;}
	if(action==='new-case'||action==='upload'){if(action==='new-case'&&!can('cases.write'))return toast('Tu rol puede consultar expedientes, no crearlos.');if(action==='upload'&&!can('documents.write'))return toast('Tu rol puede consultar documentos, no cargarlos.');if(action==='upload'&&!cases.length)return toast('Crea un expediente antes de cargar un documento.');if(action==='new-case'){const form=document.querySelector('[data-case-form]');form?.reset();syncCaseFormSubMatters('');}return openDialog(action==='new-case'?'case-modal':'upload-modal');}
	if(action==='new-category'||action==='edit-category'){if(!can('categories.manage'))return toast('Tu rol puede consultar categorías, no modificarlas.');const form=document.querySelector('[data-category-form]');form.reset();delete form.dataset.categoryId;if(action==='edit-category'){const category=categories.find((item)=>item.id===event.target.closest('[data-action="edit-category"]').dataset.categoryId);if(!category)return;form.dataset.categoryId=category.id;form.querySelector('[name=name]').value=category.name||'';form.querySelector('[name=description]').value=category.description||'';}return openDialog('category-modal');}
	if(action==='deactivate-category'){if(!can('categories.manage'))return toast('Tu rol no puede desactivar categorías.');const id=event.target.closest('[data-action="deactivate-category"]').dataset.categoryId;if(!window.confirm('¿Desactivar esta categoría?'))return;try{await request(`${paths.categories}/${id}/desactivar`,{method:'POST'});toast('Categoría desactivada.');await loadApiCollections();}catch{toast('No se pudo desactivar la categoría.');}return;}
	if(action==='invite-user'){if(apiMode==='demo')return toast('En el modo de demostración los usuarios son de ejemplo.');if(!can('users.manage'))return toast('Solo un administrador puede crear usuarios.');return openDialog('user-modal');}
	if(action==='delete-user'||action==='reactivate-user'){const button=event.target.closest(`[data-action="${action}"]`);if(apiMode==='demo'||!button?.dataset.userId)return toast('En el modo de demostración los usuarios son de ejemplo.');if(!can('users.manage'))return toast('Solo un administrador puede cambiar el acceso de los usuarios.');const name=button.dataset.userName||'este usuario';const suspending=action==='delete-user';if(!window.confirm(suspending?`¿Suspender a ${name}? Perderá el acceso hasta que un administrador lo reactive.`:`¿Reactivar a ${name}?`))return;try{await request(`${paths.user(button.dataset.userId)}/${suspending?'suspender':'reactivar'}`,{method:'POST'});toast(suspending?'Usuario suspendido.':'Usuario reactivado.');await loadApiCollections();}catch{toast('No se pudo actualizar el usuario.');}return;}
	if(event.target.closest('[data-open-login]')){showAuthForm('login');return;}
	if(event.target.closest('[data-open-register]')){showAuthForm('register');return;}
	if(event.target.closest('[data-back-landing]')){showLanding();return;}
	if(event.target.closest('[data-google-login]')){
		const activeForm=document.querySelector('[data-login-form]:not([hidden])')||document.querySelector('[data-register-form]:not([hidden])');
		const error=activeForm?.querySelector('[data-login-error],[data-register-error]');
		if(error)error.hidden=true;
		try{
			const credential=await signInWithGoogle();
			const idToken=await credential.user.getIdToken();
			const orgField=document.querySelector('[data-register-form] input[name="organization"]');
			const organization=orgField?String(orgField.value||'').trim():'';
			const response=await fetch(`${apiBase}${paths.googleLogin}`,{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json',Authorization:`Bearer ${idToken}`},body:JSON.stringify({idToken,organization})});
			const session=await response.json().catch(()=>({}));
			if(!response.ok)throw new Error(session.message||'No se pudo iniciar sesión con Google.');
			const user={...session.user,home:session.home||'/dashboard'};
			writeSession({accessToken:session.accessToken,user,organization:session.organization});
			state.user=user;state.organization=session.organization;
			showGate('app');goHome();paintChrome();render();await loadApiCollections();
		}catch(googleError){
			if(error){error.textContent=googleError?.message||'No se pudo iniciar sesión con Google.';error.hidden=false;}
		}
		return;
	}
	if(event.target.closest('[data-logout]')){if(apiMode==='demo')return;try{await request(paths.logout,{method:'POST'});}catch{}try{await logOutFirebase();}catch{}clearSession();cases.length=0;documents.length=0;users.length=0;state.chat=[];state.conversationId=null;state.assistantCaseId='';state.assistantDocumentId='';state.assistantCaseQuery='';state.assistantDocumentQuery='';showLanding();return;}
	if(event.target.closest('[data-dismiss]'))event.target.closest('dialog').close();
	if(event.target.closest('[data-menu-toggle]')){document.querySelector('#sidebar').classList.toggle('is-open');document.querySelector('[data-scrim]').classList.toggle('is-visible');}
	if(event.target.closest('[data-scrim]')){document.querySelector('#sidebar').classList.remove('is-open');document.querySelector('[data-scrim]').classList.remove('is-visible');}
	if(event.target.closest('[data-notifications]')){const pop=document.querySelector('[data-notification-popover]');pop.hidden=!pop.hidden;}
	const readNotification=event.target.closest('[data-notification-read]');
	if(readNotification){if(apiMode!=='demo'){try{await request(paths.notificationRead(readNotification.dataset.notificationRead),{method:'POST'});await loadNotificationPage();}catch{toast('No se pudo marcar la notificación.');}}return;}
	if(event.target.closest('[data-notifications-read-all]')){if(apiMode==='demo')return toast('En el modo de demostración los avisos son de ejemplo.');try{await request(paths.notificationReadAll,{method:'POST'});await loadNotificationPage();toast('Notificaciones marcadas como leídas.');}catch{toast('No se pudieron marcar las notificaciones.');}return;}
	const unreadToggle=event.target.closest('[data-notifications-unread]');if(unreadToggle){state.notificationUnread=unreadToggle.dataset.notificationsUnread==='1';state.paging.notifications.page=1;if(apiMode!=='demo')return loadNotificationPage();render();return;}
	const settingsReset=event.target.closest('[data-settings-reset]');
	if(settingsReset){const form=settingsReset.closest('form');if(!form)return;const name=form.querySelector('[name=name]');const email=form.querySelector('[name=email]');if(name)name.value=state.user?.name||'';if(email)email.value=state.user?.email||'';const error=form.querySelector('[data-settings-error]');if(error){error.hidden=true;error.textContent='';}form.querySelectorAll('[aria-invalid]').forEach((field)=>field.removeAttribute('aria-invalid'));return;}
	const settingsSection=event.target.closest('button[data-settings-section]');
	if(settingsSection){if(settingsSection.dataset.settingsSection==='appearance'&&!canCustomizeAppearance())return toast('Tu rol no puede cambiar la apariencia.');state.settingsSection=settingsSection.dataset.settingsSection;state.view='settings';const next=state.settingsSection==='password'?'/settings/password':state.settingsSection==='appearance'?'/settings/appearance':'/settings/profile';if(location.pathname!==next)history.pushState({view:'settings'},'',next);render();return;}
	const paletteChoice=event.target.closest('[data-palette-choice]');
	if(paletteChoice){if(!canCustomizeAppearance())return toast('Tu rol no puede cambiar la apariencia.');applyColorPalette(paletteChoice.dataset.paletteChoice);if(state.view==='settings')render();toast('Paleta de color aplicada.');return;}
	const tenantIcon=event.target.closest('[data-tenant-icon]');
	if(tenantIcon){if(!can('users.manage'))return toast('Solo un administrador puede cambiar el ícono del espacio.');const nextIcon=tenantIcon.dataset.tenantIcon;if(apiMode==='demo'){state.organization={...state.organization,icon:nextIcon};paintChrome();render();return toast('Ícono del espacio actualizado.');}try{const response=await request(paths.organization,{method:'PATCH',body:JSON.stringify({icon:nextIcon})});state.organization={...state.organization,...response.data};writeSession({...readSession(),organization:state.organization});paintChrome();render();toast('Ícono del espacio actualizado.');}catch(error){toast(error?.message && !String(error.message).startsWith('API ') ? error.message : 'No se pudo guardar el ícono.');}return;}
	if(event.target.closest('[data-delete-profile]')){if(apiMode==='demo')return toast('En el modo de demostración la cuenta es de ejemplo.');if(!window.confirm('¿Suspender tu cuenta? Tendrás que pedir a un administrador que la reactive.'))return;try{await webRequest('/settings/profile',{method:'DELETE'});}catch{}clearSession();showLanding();return;}
	const pickCase=event.target.closest('[data-assistant-case]');
	if(pickCase){
		const caseId=pickCase.dataset.assistantCase;
		const alreadyOpen=Boolean(state.assistantExpandedCases[caseId]);
		if(state.assistantCaseId===caseId){
			state.assistantExpandedCases={...state.assistantExpandedCases,[caseId]:!alreadyOpen};
		}else{
			state.assistantCaseId=caseId;
			state.assistantExpandedCases={...state.assistantExpandedCases,[caseId]:true};
			state.assistantDocumentId='';
			state.assistantDocumentQuery='';
			state.assistantPreviewText='';
			state.assistantPreviewStatus='idle';
			resetAssistantThread();
		}
		render();
		return;
	}
	const pickDocument=event.target.closest('[data-assistant-document]');
	if(pickDocument){
		const doc=documents.find((item)=>item.id===pickDocument.dataset.assistantDocument);
		state.assistantDocumentId=pickDocument.dataset.assistantDocument;
		if(doc?.caseId){
			state.assistantCaseId=doc.caseId;
			state.assistantExpandedCases={...state.assistantExpandedCases,[doc.caseId]:true};
		}
		state.assistantPreviewText='';
		state.assistantPreviewStatus='loading';
		resetAssistantThread();
		render();
		return;
	}
	if(event.target.closest('[data-assistant-library-toggle]')){
		state.assistantLibraryCollapsed=!state.assistantLibraryCollapsed;
		render();
		return;
	}
	const chatAction=event.target.closest('[data-chat-action]');
	if(chatAction){
		const index=Number(chatAction.dataset.chatIndex);
		if(chatAction.dataset.chatAction==='copy'){await copyAssistantAnswer(index);return;}
		if(chatAction.dataset.chatAction==='export'){exportAssistantAnswer(index);return;}
		if(chatAction.dataset.chatAction==='regenerate'){await regenerateAssistantAnswer(index);return;}
	}
	const suggestion=event.target.closest('[data-prompt]');if(suggestion){if(state.view!=='assistant')changeView('assistant');ask(suggestion.dataset.prompt);return;}
	if(event.target.closest('[data-chat-clear]')){resetAssistantThread();render();}
});
(function bindAssistantResize(){
	let active=null;
	const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
	document.addEventListener('pointerdown',(event)=>{
		const handle=event.target.closest('[data-assistant-resize]');
		if(!handle||state.view!=='assistant'||state.assistantLibraryCollapsed&&handle.dataset.assistantResize==='library')return;
		const workspace=document.querySelector('[data-assistant-workspace]');
		if(!workspace)return;
		active={
			type:handle.dataset.assistantResize,
			startX:event.clientX,
			library:state.assistantLibraryWidth||280,
			chat:state.assistantChatWidth||380,
			workspaceWidth:workspace.getBoundingClientRect().width,
			handle,
		};
		handle.classList.add('is-dragging');
		document.body.classList.add('is-resizing-assistant');
		handle.setPointerCapture?.(event.pointerId);
		event.preventDefault();
	});
	document.addEventListener('pointermove',(event)=>{
		if(!active)return;
		const delta=event.clientX-active.startX;
		if(active.type==='library'){
			state.assistantLibraryWidth=clamp(active.library+delta,220,Math.min(420,active.workspaceWidth*0.4));
			const library=document.querySelector('[data-assistant-library]');
			if(library)library.style.width=`${state.assistantLibraryWidth}px`;
		}else{
			state.assistantChatWidth=clamp(active.chat-delta,300,Math.min(560,active.workspaceWidth*0.5));
			const chat=document.querySelector('[data-assistant-chat]');
			if(chat)chat.style.width=`${state.assistantChatWidth}px`;
		}
	});
	const endResize=(event)=>{
		if(!active)return;
		active.handle.classList.remove('is-dragging');
		document.body.classList.remove('is-resizing-assistant');
		try{active.handle.releasePointerCapture?.(event.pointerId);}catch{}
		active=null;
	};
	document.addEventListener('pointerup',endResize);
	document.addEventListener('pointercancel',endResize);
})();
const syncFileInputUi=(input)=>{
	const file=input.files?.[0];
	const label=input.closest('.drop-zone')?.querySelector('[data-dropzone-label]');
	if(label)label.textContent=file?file.name:(label.dataset.dropzoneLabel||'Selecciona un PDF o Word (.doc, .docx)');
	if(input.closest('[data-upload-form]')){
		const title=document.querySelector('[data-upload-form] [name=title]');
		if(file&&title&&!title.value)title.value=file.name.replace(/\.[^.]+$/,'');
	}
};
document.addEventListener('input',(event)=>{
	if(event.target.matches('[data-list-search]')){state.query=event.target.value;const position=event.target.selectionStart;const restore=()=>{const input=content().querySelector('[data-list-search]');input?.focus();input?.setSelectionRange(position,position);};if(apiMode==='demo'||state.selectedCaseId){render();restore();return;}clearTimeout(listReloadTimer);listReloadTimer=setTimeout(async()=>{if(state.paging[state.view])state.paging[state.view].page=1;if(state.view==='cases')await loadCasePage();if(state.view==='documents')await loadDocumentPage();restore();},280);}
	if(event.target.matches('[data-upload-form] input[type=file], [data-document-version-form] input[type=file]'))syncFileInputUi(event.target);
});
document.addEventListener('reset',(event)=>{
	const label=event.target?.querySelector?.('[data-dropzone-label]');
	if(label)label.textContent=label.dataset.dropzoneLabel||'Selecciona un PDF o Word (.doc, .docx)';
});
document.addEventListener('change',(event)=>{
	if(event.target.matches('[data-upload-form] input[type=file], [data-document-version-form] input[type=file]')){syncFileInputUi(event.target);return;}
	if(event.target.matches('[data-status-filter]')){state.filter=event.target.value;if(apiMode!=='demo'&&(state.view==='cases'||state.view==='documents')){state.paging[state.view].page=1;return state.view==='cases'?loadCasePage():loadDocumentPage();}window.requestAnimationFrame(()=>render());return;}
	if(event.target.matches('[data-case-form-matter]')){syncCaseFormSubMatters(event.target.value);return;}
	if(event.target.matches('[data-case-form-submatter]')){const hint=document.querySelector('[data-case-form-submatter-hint]');if(hint){const current=findSubMatter(event.target.value);hint.textContent=current?current.description:'';hint.hidden=!current;}return;}
	if(event.target.matches('[data-matter-filter]')){state.matterFilter=event.target.value;if(state.matterFilter!=='all'&&state.subMatterFilter!=='all'){const allowed=subMattersFor(state.matterFilter);if(!allowed.some((sub)=>sub.id===state.subMatterFilter))state.subMatterFilter='all';}if(apiMode!=='demo'&&state.view==='cases'){state.paging.cases.page=1;return loadCasePage();}window.requestAnimationFrame(()=>render());return;}
	if(event.target.matches('[data-submatter-filter]')){state.subMatterFilter=event.target.value;if(state.subMatterFilter!=='all'){const sub=findSubMatter(state.subMatterFilter);if(sub&&state.matterFilter!=='all'&&state.matterFilter!==sub.matterId)state.matterFilter=sub.matterId;}if(apiMode!=='demo'&&state.view==='cases'){state.paging.cases.page=1;return loadCasePage();}window.requestAnimationFrame(()=>render());return;}
	if(event.target.matches('[data-case-matter]')){
		const select=event.target;const id=select.dataset.caseMatter;const matter=select.value;const item=cases.find((entry)=>entry.id===id);
		if(!can('cases.write')||!item||!matter||item.matter===matter){if(item)select.value=item.matter||'';return;}
		const previousMatter=item.matter||'';const previousSub=item.subMatter||null;
		const validSubs=subMattersFor(matter);
		const nextSub=validSubs.some((sub)=>sub.id===item.subMatter)?item.subMatter:null;
		item.matter=matter;item.subMatter=nextSub;
		const rowItem=(state.caseRows||[]).find((entry)=>entry.id===id);
		if(rowItem){rowItem.matter=matter;rowItem.subMatter=nextSub;}
		const subSelect=select.closest('tr')?.querySelector('[data-case-submatter]');
		if(subSelect){
			subSelect.disabled=!validSubs.length;
			subSelect.innerHTML=`<option value="">Sin subcategoría</option>${validSubs.map((sub)=>`<option value="${escapeHtml(sub.id)}">${escapeHtml(sub.name)}</option>`).join('')}`;
			subSelect.value=nextSub||'';
			subSelect.title=findSubMatter(nextSub)?.description||'Selecciona una subcategoría';
		}
		select.disabled=true;if(subSelect)subSelect.disabled=true;
		if(apiMode==='demo'){select.disabled=false;if(subSelect)subSelect.disabled=!validSubs.length;toast('Categoría actualizada.');return;}
		request(`${paths.cases}/${id}`,{method:'PATCH',body:JSON.stringify({matter,subMatter:nextSub})})
			.then(()=>toast('Categoría actualizada.'))
			.catch(()=>{item.matter=previousMatter||null;item.subMatter=previousSub;if(rowItem){rowItem.matter=previousMatter||null;rowItem.subMatter=previousSub;}render();toast('No se pudo cambiar la categoría.');})
			.finally(()=>{select.disabled=false;if(subSelect)subSelect.disabled=!subMattersFor(item.matter).length;});
		return;
	}
	if(event.target.matches('[data-case-submatter]')){
		const select=event.target;const id=select.dataset.caseSubmatter;const subMatter=select.value||null;const item=cases.find((entry)=>entry.id===id);
		if(!can('cases.write')||!item||item.subMatter===subMatter){if(item)select.value=item.subMatter||'';return;}
		const previous=item.subMatter||null;
		item.subMatter=subMatter;
		const rowItem=(state.caseRows||[]).find((entry)=>entry.id===id);
		if(rowItem)rowItem.subMatter=subMatter;
		select.title=findSubMatter(subMatter)?.description||'Selecciona una subcategoría';
		select.disabled=true;
		if(apiMode==='demo'){select.disabled=false;toast('Subcategoría actualizada.');return;}
		request(`${paths.cases}/${id}`,{method:'PATCH',body:JSON.stringify({matter:item.matter,subMatter})})
			.then(()=>toast('Subcategoría actualizada.'))
			.catch(()=>{item.subMatter=previous;if(rowItem)rowItem.subMatter=previous;select.value=previous||'';toast('No se pudo cambiar la subcategoría.');})
			.finally(()=>{select.disabled=false;});
		return;
	}
	if(event.target.matches('[data-category-filter]')){state.categoryFilter=event.target.value;if(apiMode!=='demo'&&state.view==='documents'){state.paging.documents.page=1;return loadDocumentPage();}window.requestAnimationFrame(()=>render());return;}
	if(event.target.matches('[data-case-status]')){
		const select=event.target;const id=select.dataset.caseStatus;const status=select.value;const item=cases.find((entry)=>entry.id===id);
		if(!can('cases.write')||!item||item.status===status)return;
		const previous=item.status;item.status=status;select.disabled=true;
		if(apiMode==='demo'){select.disabled=false;toast('Estado actualizado.');return;}
		request(`${paths.cases}/${id}/transiciones`,{method:'POST',body:JSON.stringify({status})})
			.then(()=>toast('Estado actualizado.'))
			.catch(()=>{item.status=previous;select.value=previous;toast('No se pudo cambiar el estado.');})
			.finally(()=>{select.disabled=false;});
	}
	if(event.target.matches('[data-user-role]')){const select=event.target;if(!can('users.manage')||apiMode==='demo')return toast('En el modo de demostración los roles son de ejemplo.');request(`${paths.user(select.dataset.userRole)}/roles`,{method:'PUT',body:JSON.stringify({roles:[select.value]})}).then(()=>loadApiCollections()).then(()=>toast('Rol actualizado.')).catch(()=>{toast('No se pudo cambiar el rol.');loadApiCollections();});}
	if(event.target.matches('[data-appearance]')){if(!canCustomizeAppearance())return toast('Tu rol no puede cambiar la apariencia.');applyAppearanceMode(event.target.value);toast('Modo de apariencia guardado.');}
});
document.addEventListener('input',(event)=>{
	if(!event.target.matches('[data-delete-case-phrase]'))return;
	const expected='Quiero borrar este expediente';
	event.target.form.querySelector('[data-delete-case-submit]').disabled=event.target.value.trim()!==expected;
});
document.addEventListener('submit',async(event)=>{
	if(event.target.matches('[data-delete-case-form]')){
		event.preventDefault();
		const dialog=event.target.closest('dialog');
		const phrase=event.target.querySelector('[data-delete-case-phrase]').value.trim();
		if(phrase!=='Quiero borrar este expediente')return;
		const caseId=dialog.dataset.caseId;
		try{await request(`${paths.cases}/${caseId}`,{method:'DELETE'});dialog.close();toast('Expediente eliminado.');await loadApiCollections();}catch(error){toast(error?.message && !String(error.message).startsWith('API ') ? error.message : 'No se pudo eliminar el expediente.');}
		return;
	}
	if(event.target.matches('[data-join-form]')){
		event.preventDefault();
		const email=String(new FormData(event.target).get('email')||'').trim();
		const field=document.querySelector('[data-register-form] input[name="email"]');
		if(field)field.value=email;
		showAuthForm('register');
		return;
	}
	if(event.target.matches('[data-register-form]')){
		event.preventDefault();const form=event.target,error=form.querySelector('[data-register-error]'),payload=Object.fromEntries(new FormData(form));error.hidden=true;
		if(payload.password!==payload.password_confirmation){error.textContent='Las contraseñas no coinciden.';error.hidden=false;return;}
		delete payload.password_confirmation;
		delete payload.plan;
		try{
			const created=await fetch(`${apiBase}${paths.register}`,{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify(payload)});
			const createdBody=await created.json().catch(()=>({}));
			if(!created.ok)throw new Error(createdBody.message||'No se pudo crear la cuenta.');
			const response=await fetch(`${apiBase}${paths.login}`,{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify({email:payload.email,password:payload.password})});
			if(!response.ok)throw new Error('La cuenta se creó, pero no se pudo iniciar sesión.');
			const session=await response.json();const user={...session.user,home:session.home||'/dashboard'};writeSession({accessToken:session.accessToken,user,organization:session.organization});state.user=user;state.organization=session.organization;showGate('app');goHome();paintChrome();render();await loadApiCollections();
		}catch(registerError){error.textContent=registerError.message||'No se pudo crear la cuenta.';error.hidden=false;}
		return;
	}
	if(event.target.matches('[data-login-form]')){
		event.preventDefault();const form=event.target,error=form.querySelector('[data-login-error]'),payload=Object.fromEntries(new FormData(form));error.hidden=true;
		try{
			const response=await fetch(`${apiBase}${paths.login}`,{method:'POST',credentials:'same-origin',headers:{Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify(payload)});
			if(!response.ok)throw new Error('invalid');
			const session=await response.json();
			if(session.platform===true && session.redirect==='/superadmin'){window.location.assign('/superadmin');return;}
			const user={...session.user,home:session.home||'/dashboard'};writeSession({accessToken:session.accessToken,user,organization:session.organization});state.user=user;state.organization=session.organization;showGate('app');goHome();paintChrome();render();await loadApiCollections();
		}catch{error.textContent='Correo o contraseña incorrectos.';error.hidden=false;}
	}
	if(event.target.matches('[data-category-form]')){
		event.preventDefault();const form=event.target,payload=Object.fromEntries(new FormData(form));
		if(apiMode!=='demo'){try{if(form.dataset.categoryId)await request(`${paths.categories}/${form.dataset.categoryId}`,{method:'PATCH',body:JSON.stringify(payload)});else await request(paths.categories,{method:'POST',body:JSON.stringify(payload)});await loadApiCollections();}catch{return toast('No se pudo guardar la categoría.');}form.closest('dialog').close();form.reset();delete form.dataset.categoryId;toast('Categoría guardada.');return;}
		categories.unshift({...payload,id:`cat-${Date.now()}`,active:true});form.closest('dialog').close();form.reset();toast('Categoría creada.');if(state.view==='categories')render();
	}
	if(event.target.matches('[data-settings-profile]')){
		event.preventDefault();
		const form=event.target;
		if(apiMode==='demo')return toast('En el modo de demostración el perfil es de ejemplo.');
		await submitSettingsForm(form, async () => {
			const profile=await webRequest('/settings/profile',{method:'PATCH',body:JSON.stringify(Object.fromEntries(new FormData(form)))});
			state.user={...state.user,...profile.data};
			writeSession({...readSession(),user:state.user});
			paintChrome();
			render();
			toast('Perfil actualizado.');
		}, 'No se pudo actualizar el perfil.');
	}
	if(event.target.matches('[data-settings-password]')){
		event.preventDefault();
		const form=event.target;
		if(apiMode==='demo')return toast('En el modo de demostración no se cambia la contraseña.');
		await submitSettingsForm(form, async () => {
			await webRequest('/settings/password',{method:'PUT',body:JSON.stringify(Object.fromEntries(new FormData(form)))});
			form.reset();
			toast('Contraseña actualizada.');
		}, 'No se pudo cambiar la contraseña.');
	}
	if(event.target.matches('[data-user-form]')){
		event.preventDefault();const form=event.target,raw=Object.fromEntries(new FormData(form));
		const payload={name:raw.name,email:raw.email,password:raw.password,role:raw.role};
		try{await request(paths.users,{method:'POST',body:JSON.stringify(payload)});form.closest('dialog').close();form.reset();toast('Usuario creado.');await loadApiCollections();}catch{toast('No se pudo crear el usuario. Revisa el correo y que la contraseña tenga al menos 12 caracteres.');}
	}
	if(event.target.matches('[data-case-form]')){
		event.preventDefault();const form=event.target,payload=Object.fromEntries(new FormData(form));
		if(!payload.subMatter)payload.subMatter=null;
		if(apiMode!=='demo'){try{await request(paths.cases,{method:'POST',body:JSON.stringify(payload)});await loadApiCollections();}catch{return toast('No se pudo crear el expediente. Revisa los datos y el backend.');}form.closest('dialog').close();form.reset();syncCaseFormSubMatters('');toast('Expediente creado correctamente.');return;}
		cases.unshift({...payload,id:`case-${Date.now()}`,status:'draft',documents:0,owner:'Mariana García',updated:'Ahora'});form.closest('dialog').close();form.reset();syncCaseFormSubMatters('');toast('Expediente creado correctamente.');if(state.view==='cases')render();
	}
	if(event.target.matches('[data-document-edit-form]')){
		event.preventDefault();const form=event.target,payload=Object.fromEntries(new FormData(form)),doc=findDocument(payload.documentId);if(!doc)return;
		if(apiMode!=='demo'){try{await request(paths.document(doc.id),{method:'PATCH',body:JSON.stringify({title:payload.title,description:payload.description||null})});await loadApiCollections();}catch{return toast('No se pudieron guardar los datos del documento.');}form.closest('dialog').close();toast('Datos del documento actualizados.');return;}
		doc.title=payload.title;doc.description=payload.description;form.closest('dialog').close();toast('Datos del documento actualizados.');render();
	}
	if(event.target.matches('[data-document-version-form]')){
		event.preventDefault();const form=event.target,data=new FormData(form),file=data.get('file'),doc=findDocument(data.get('documentId'));if(!doc)return;if(!(file instanceof File)||file.size>25*1024*1024)return toast('El archivo supera el límite de 25 MB.');if(!/\.(pdf|docx?)$/i.test(file.name)&&!/(pdf|msword|wordprocessingml)/i.test(file.type||''))return toast('Formato no admitido. Usa archivos PDF, .doc o .docx.');
		if(apiMode!=='demo'){data.delete('documentId');try{await request(`${paths.versions(doc.id)}`,{method:'POST',body:data});await loadApiCollections();}catch(error){return toast(error?.message && !String(error.message).startsWith('API ') ? error.message : 'No se pudo cargar la nueva versión.');}form.closest('dialog').close();form.reset();toast(can('documents.process') ? 'Nueva versión cargada. La extracción de texto volverá a ejecutarse.' : 'Nueva versión cargada. En el plan Free queda guardada, sin OCR.');return;}
		doc.status='processing';doc.size=`${Math.max(1,Math.round(file.size/1024))} KB`;doc.date='Ahora';doc.type=file.name.split('.').pop().toUpperCase();form.closest('dialog').close();form.reset();toast('Nueva versión cargada.');render();
	}
	if(event.target.matches('[data-upload-form]')){
		event.preventDefault();const form=event.target,data=new FormData(form),file=data.get('file');if(!(file instanceof File)||file.size>25*1024*1024)return toast('El archivo supera el límite de 25 MB.');if(!/\.(pdf|docx?)$/i.test(file.name)&&!/(pdf|msword|wordprocessingml)/i.test(file.type||''))return toast('Formato no admitido. Usa archivos PDF, .doc o .docx.');
		if(apiMode!=='demo'){try{await request('/documentos/archivo',{method:'POST',body:data});await loadApiCollections();}catch(error){return toast(error?.message && !String(error.message).startsWith('API ') ? error.message : 'No se pudo cargar el documento. Revisa el expediente y el archivo.');}form.closest('dialog').close();form.reset();toast(can('documents.process') ? 'Documento cargado. El texto ya quedó extraído para consultar.' : 'Documento cargado. En el plan Free queda guardado, sin OCR ni búsqueda.');return;}
		const related=cases.find((item)=>item.id===data.get('caseId'));documents.unshift({id:`doc-${Date.now()}`,title:data.get('title'),caseId:data.get('caseId'),caseName:related?.title||'Expediente',type:file.name.split('.').pop().toUpperCase(),status:'processing',date:'Ahora',size:`${Math.max(1,Math.round(file.size/1024))} KB`,owner:'Mariana García'});form.closest('dialog').close();form.reset();toast('Documento cargado. El OCR comenzará en breve.');if(['documents','dashboard'].includes(state.view))render();
	}
	if(event.target.matches('[data-topbar-search]')){
		event.preventDefault();
		const q=String(new FormData(event.target).get('query')||'').trim();
		state.query=q;
		if(allowedViews().includes('search')){
			if(state.view!=='search')changeView('search');
			state.searchHits=null;
			if(apiMode!=='demo'){try{await runSearch(1);}catch{state.searchHits=[];state.paging.search={page:1,lastPage:1,total:0};toast('No se pudo completar la búsqueda.');render();}}
			else{const needle=q.toLowerCase();state.searchHits=documents.filter((doc)=>`${doc.title} ${doc.caseName||''}`.toLowerCase().includes(needle)).map((doc)=>({...doc,match:'exact',excerpt:doc.title}));state.paging.search={page:1,lastPage:1,total:state.searchHits.length};render();}
		}else if(allowedViews().includes('documents')){
			if(state.view!=='documents')changeView('documents');
			if(apiMode!=='demo'){state.paging.documents.page=1;await loadDocumentPage();}
			else render();
		}
		return;
	}
	if(event.target.matches('[data-search-form]')){
		event.preventDefault();const formData=new FormData(event.target);state.query=formData.get('query')||'';state.categoryFilter=formData.get('categoryId')||'all';state.searchCaseId=formData.get('caseId')||'';state.searchMode=formData.get('mode')||'hybrid';state.searchHits=null;
		if(apiMode!=='demo'){try{await runSearch(1);}catch{state.searchHits=[];state.paging.search={page:1,lastPage:1,total:0};toast('No se pudo completar la búsqueda. Revisa el servicio de indexación.');render();}}
		else{const needle=state.query.trim().toLowerCase();state.searchHits=documents.filter((doc)=>`${doc.title} ${doc.caseName||''}`.toLowerCase().includes(needle)).map((doc)=>({...doc,match:'exact',excerpt:doc.title}));state.paging.search={page:1,lastPage:1,total:state.searchHits.length};render();}
	}
	if(event.target.matches('[data-audit-filters]')){
		event.preventDefault();const data=new FormData(event.target);state.auditActor=data.get('usuarioId')||data.get('actorId')||'';state.auditAction=data.get('accion')||'';state.auditResource=data.get('tipoObjeto')||data.get('resourceType')||'';state.auditCaseId=data.get('expedienteId')||'';state.auditFrom=data.get('from')||'';state.auditTo=data.get('to')||'';state.paging.audit.page=1;loadAuditPage();return;
	}
	if(event.target.matches('[data-audit-ai-form]')){
		event.preventDefault();const q=String(new FormData(event.target).get('question')||'').trim();askAuditAi(q);return;
	}
	if(event.target.matches('[data-assistant-case-search]')){event.preventDefault();state.assistantCaseQuery=new FormData(event.target).get('caseQuery')||'';render();return;}
	if(event.target.matches('[data-assistant-document-search]')){event.preventDefault();state.assistantDocumentQuery=new FormData(event.target).get('documentQuery')||'';render();return;}
	if(event.target.matches('[data-quick-ask],[data-chat-form]')){event.preventDefault();const question=new FormData(event.target).get('question');if(event.target.matches('[data-quick-ask]'))changeView('assistant');ask(question);}
});
document.addEventListener('input',(event)=>{
	if(event.target.matches('[name=caseQuery]')){
		state.assistantCaseQuery=event.target.value;
		const query=event.target.value.trim().toLowerCase();
		document.querySelectorAll('.assistant-tree .tree-case').forEach((item)=>{
			const caseText=item.dataset.searchText||'';
			const files=[...item.querySelectorAll('.tree-file')];
			const fileMatch=files.some((file)=>(file.dataset.searchText||'').includes(query));
			const visible=query===''||caseText.includes(query)||fileMatch;
			item.hidden=!visible;
			if(visible&&query){
				item.classList.add('is-open');
				files.forEach((file)=>{file.hidden=query!==''&&!(file.dataset.searchText||'').includes(query)&&!caseText.includes(query);});
			}else if(visible){
				files.forEach((file)=>{file.hidden=false;});
			}
		});
	}
});
document.addEventListener('keydown',(event)=>{
	if(event.key==='Escape'){document.querySelector('[data-notification-popover]').hidden=true;closeDocumentMenu();}
	if(event.key==='/' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.target.closest('input, textarea, select, [contenteditable]')){
		const topbarInput=document.querySelector('[data-topbar-search]:not([hidden]) input');
		if(topbarInput && !document.querySelector('.app-shell')?.hidden){
			event.preventDefault();
			topbarInput.focus();
			topbarInput.select();
		}
	}
	if(event.key==='Enter' && !event.shiftKey && event.target.matches('[data-chat-form] textarea') && !event.target.disabled){
		event.preventDefault();
		event.target.closest('form')?.requestSubmit();
	}
});
window.addEventListener('scroll',closeDocumentMenu,true);
window.addEventListener('resize',closeDocumentMenu);
function applyInitialView() {
	state.selectedCaseId = caseIdFromPath() || '';
	if (state.selectedCaseId) prepareCaseView(state.selectedCaseId);
	const initialView = viewFromPath(location.pathname) || document.documentElement.dataset.initialView;
	if (viewNames[initialView] && allowedViews().includes(initialView)) { state.view = initialView; return; }
	if (viewNames[initialView]) denyView();
}
const landingStory = [
	{ title: 'Abres el PDF del expediente', text: 'El archivo se ve en el visor, con la página y el fragmento que vas a consultar.' },
	{ title: 'Preguntas sobre ese archivo', text: 'El asistente busca en el PDF que tienes abierto, no en otro documento.' },
	{ title: 'La respuesta cita la página', text: 'Ves el plazo y puedes volver al fragmento marcado en el archivo.' },
];

function bindLandingStory() {
	const root = document.querySelector('[data-landing-story]');
	if (!root) return;
	const frames = [...root.querySelectorAll('[data-story-frame]')];
	const steps = [...root.querySelectorAll('[data-story-step]')];
	const title = root.querySelector('[data-story-title]');
	const text = root.querySelector('[data-story-text]');
	let current = -1;
	const apply = (index) => {
		if (index === current) return;
		current = index;
		const scene = landingStory[index];
		if (title) title.textContent = scene.title;
		if (text) text.textContent = scene.text;
		frames.forEach((frame, i) => frame.classList.toggle('is-active', i === index));
		steps.forEach((step, i) => step.classList.toggle('is-active', i === index));
	};
	const update = () => {
		if (window.matchMedia('(max-width: 980px)').matches) {
			const center = window.innerHeight * 0.45;
			let next = 0;
			frames.forEach((frame, index) => {
				const rect = frame.getBoundingClientRect();
				if (rect.top < center) next = index;
			});
			apply(next);
			return;
		}
		const rect = root.getBoundingClientRect();
		const distance = root.offsetHeight - window.innerHeight;
		const scrolled = Math.min(Math.max(-rect.top, 0), Math.max(distance, 1));
		const progress = distance > 0 ? scrolled / distance : 0;
		apply(Math.min(frames.length - 1, Math.floor(progress * frames.length)));
	};
	apply(0);
	window.addEventListener('scroll', update, { passive: true });
	window.addEventListener('resize', update);
	update();
}

function bindLandingNav() {
	const nav = document.querySelector('.landing-nav');
	if (!nav) return;
	const sync = () => nav.classList.toggle('is-compact', window.scrollY > 24);
	sync();
	window.addEventListener('scroll', sync, { passive: true });
}
const appearanceModes = new Set(['system', 'light', 'dark']);
const colorPalettes = new Set(['workspace', 'bosque', 'atlantico', 'onix', 'borgona']);

function applyAppearanceMode(mode) {
	const next = appearanceModes.has(mode) ? mode : 'system';
	localStorage.setItem('legalcloud.appearance', next);
	document.documentElement.dataset.theme = next;
	syncThemeColorMeta();
}

function applyColorPalette(palette) {
	const next = colorPalettes.has(palette) ? palette : 'workspace';
	localStorage.setItem('legalcloud.palette.v2', next);
	document.documentElement.dataset.palette = next;
	syncThemeColorMeta();
}

function syncThemeColorMeta() {
	const meta = document.querySelector('meta[name="theme-color"]');
	if (!meta) return;
	const canvas = getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim();
	if (canvas) meta.setAttribute('content', canvas);
}

function restoreAppearancePreferences() {
	applyAppearanceMode(localStorage.getItem('legalcloud.appearance') || document.documentElement.dataset.theme || 'system');
	applyColorPalette(localStorage.getItem('legalcloud.palette.v2') || document.documentElement.dataset.palette || 'workspace');
}

function settingsErrorText(error, fallback) {
	const message = String(error?.message || '').trim();
	if (message && !/^API \d+$/.test(message)) return message;
	return fallback;
}
async function submitSettingsForm(form, action, fallback) {
	const error = form.querySelector('[data-settings-error]');
	const save = form.querySelector('[data-settings-save]');
	if (error) { error.hidden = true; error.textContent = ''; }
	form.querySelectorAll('[aria-invalid]').forEach((field) => field.removeAttribute('aria-invalid'));
	const idle = save?.textContent || '';
	if (save) { save.disabled = true; save.setAttribute('aria-busy', 'true'); if (save.dataset.settingsSave) save.textContent = save.dataset.settingsSave; }
	form.setAttribute('aria-busy', 'true');
	try {
		await action();
	} catch (caught) {
		const message = settingsErrorText(caught, fallback);
		if (error) { error.textContent = message; error.hidden = false; }
		form.querySelectorAll('input').forEach((field) => field.setAttribute('aria-invalid', 'true'));
		toast(message);
	} finally {
		form.removeAttribute('aria-busy');
		if (save?.isConnected) { save.disabled = false; save.removeAttribute('aria-busy'); if (idle) save.textContent = idle; }
	}
}
function guardAppearanceSection() {
	if (canCustomizeAppearance()) return;
	if (state.settingsSection !== 'appearance' && location.pathname !== '/settings/appearance') return;
	state.settingsSection = 'profile';
	if (location.pathname === '/settings/appearance') history.replaceState({ view: 'settings' }, '', '/settings/profile');
}
function boot(){
	drawIcons();
	bindLandingNav();
	bindLandingStory();
	bindCheckout({
		onActivated: async ({ user, organization }) => {
			state.user = user;
			state.organization = organization;
			showGate('app');
			goHome();
			paintChrome();
			render();
			await loadApiCollections();
			toast(`Plan ${organization?.plan?.toUpperCase?.() || ''} activado correctamente.`);
		},
	});
	state.settingsSection = document.documentElement.dataset.initialSettingsSection || 'profile';
	restoreAppearancePreferences();
	window.addEventListener('popstate', () => {
		if (location.pathname === '/settings/appearance') state.settingsSection = 'appearance';
		else if (location.pathname === '/settings/password') state.settingsSection = 'password';
		else if (location.pathname === '/settings/profile') state.settingsSection = 'profile';
		guardAppearanceSection();
		const view = viewFromPath(location.pathname);
		if (view) changeView(view, false);
	});
	if(apiMode==='demo'){applyInitialView();showGate('app');paintChrome();render();return;}
	cases.length=0;documents.length=0;users.length=0;categories.length=0;
	const session=readSession();
	if(!session?.accessToken){showLanding();return;}
	state.user=session.user;state.organization=session.organization;guardAppearanceSection();applyInitialView();showGate('app');paintChrome();render();loadApiCollections();
}
boot();
