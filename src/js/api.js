import { paintChrome, showAuth, toast } from './chrome';
import { render } from './views';
import { formatWhen, initials } from './format';
import { caseIdFromPath, paths } from './endpoints';
import {
    apiBase, apiMode, can, canAudit, canManageUsers, cases, categories, clearSession, documents, readSession, roleLabel, state, users, writeSession,
} from './store';

function apiHeaders(extra = {}) {
	const headers = { Accept: 'application/json', ...extra };
	// Tenant is resolved server-side from the bearer user; never send client org hints.
	delete headers['X-Organization-Id'];
	delete headers['X-Tenant-Id'];
	delete headers['x-organization-id'];
	delete headers['x-tenant-id'];
	const token = readSession()?.accessToken;
	if (token) headers.Authorization = `Bearer ${token}`;
	return headers;
}
export async function request(path, options = {}) {
	const headers = apiHeaders({
		...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
		...options.headers,
	});
	const response = await fetch(`${apiBase}${path}`, { ...options, headers });
	if (response.status === 401 && apiMode !== 'demo') { clearSession(); showAuth(true); }
	if (!response.ok) throw new Error(await errorDetail(response));
	return response.status === 204 ? null : response.json();
}
export async function webRequest(path, options = {}) {
	const csrf = decodeURIComponent(document.cookie.split('; ').find((row) => row.startsWith('XSRF-TOKEN='))?.split('=').slice(1).join('=') || '');
	const headers = apiHeaders({
		'X-XSRF-TOKEN': csrf,
		'X-Requested-With': 'XMLHttpRequest',
		...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
		...options.headers,
	});
	const response = await fetch(path, { credentials: 'same-origin', ...options, headers });
	if (response.status === 401 && apiMode !== 'demo') { clearSession(); showAuth(true); }
	if (!response.ok) throw new Error(await errorDetail(response));
	return response.status === 204 ? null : response.json();
}
async function errorDetail(response) {
	let detail = '';
	try {
		const body = await response.json();
		if (body?.errors && typeof body.errors === 'object') {
			const first = Object.values(body.errors).flat().find((item) => typeof item === 'string' && item.trim());
			if (first) detail = first;
		}
		if (!detail && typeof body?.message === 'string') detail = body.message;
	} catch { /* respuesta sin JSON */ }
	return detail || `API ${response.status}`;
}
export async function streamRequest(path, body, onToken) {
	const headers = apiHeaders({ 'Content-Type': 'application/json', Accept: 'text/event-stream' });
	const response = await fetch(`${apiBase}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
	if (response.status === 401 && apiMode !== 'demo') { clearSession(); showAuth(true); }
	if (!response.ok) throw new Error(await errorDetail(response));
	if (!response.body) throw new Error('El servidor no envió la respuesta.');
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	let donePayload = null;
	const consume = (block) => {
		const lines = block.split(/\r?\n/);
		let event = 'message';
		const data = [];
		lines.forEach((line) => {
			if (line.startsWith('event:')) event = line.slice(6).trim();
			if (line.startsWith('data:')) data.push(line.slice(5).trim());
		});
		if (!data.length) return;
		let payload = {};
		try { payload = JSON.parse(data.join('\n')); } catch { return; }
		if (event === 'token' && payload.text) onToken(String(payload.text));
		if (event === 'error') throw new Error(payload.message || 'No se pudo completar la consulta.');
		if (event === 'done') donePayload = payload;
	};
	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		const parts = buffer.split(/\r?\n\r?\n/);
		buffer = parts.pop() || '';
		parts.forEach(consume);
	}
	buffer += decoder.decode();
	if (buffer.trim()) consume(buffer);
	return donePayload;
}
export async function loadConversations() {
	if (apiMode === 'demo') return;
	const payload = await request(`${paths.conversations}?perPage=100`);
	state.conversations = payload.data || [];
}
const pageSize = 20;

export function readPage(payload, fallbackPage = 1) {
	const meta = payload?.meta || {};
	const page = Number(meta.currentPage ?? meta.current_page ?? fallbackPage) || fallbackPage;
	const lastPage = Math.max(1, Number(meta.lastPage ?? meta.last_page ?? 1) || 1);
	const total = Number(meta.total ?? (payload?.data || []).length) || 0;
	return { page, lastPage, total };
}

function mapCase(item) {
	return { ...item, documents: item.documentCount || item.documents || 0, owner: users.find((user) => user.id === item.ownerId)?.name || 'Equipo legal', updated: formatWhen(item.updatedAt) };
}

function mapDocument(item) {
	const mime = String(item.mimeType || '').toLowerCase();
	const name = String(item.currentVersion?.fileName || item.title || '').toLowerCase();
	const type = mime.includes('wordprocessingml') || name.endsWith('.docx')
		? 'DOCX'
		: mime.includes('msword') || name.endsWith('.doc')
			? 'DOC'
			: mime.includes('image') || /\.(png|jpe?g|webp|gif|bmp|tiff?)$/.test(name)
				? 'IMG'
				: mime.startsWith('text/') || /\.(txt|md|csv)$/.test(name)
					? 'TXT'
					: 'PDF';
	return {
		...item,
		caseName: cases.find((caseItem) => caseItem.id === item.caseId)?.title || 'Expediente',
		type,
		date: formatWhen(item.createdAt),
		size: item.sizeBytes ? `${Math.max(1, Math.round(item.sizeBytes / 1024))} KB` : '—',
		owner: 'Equipo legal',
	};
}

function auditFilters() {
	return {
		usuarioId: state.auditActor,
		accion: state.auditAction,
		tipoObjeto: state.auditResource,
		expedienteId: state.auditCaseId,
		from: state.auditFrom,
		to: state.auditTo,
	};
}

async function refreshUnreadCount() {
	try {
		const payload = await request(paths.notificationUnread);
		state.unreadCount = Number(payload.count) || 0;
	} catch { /* El punto usa el último conteo conocido. */ }
}

function listQuery(key, extra = {}) {
	const params = new URLSearchParams({ perPage: String(pageSize), page: String(state.paging[key].page || 1) });
	Object.entries(extra).forEach(([name, value]) => {
		if (value !== undefined && value !== null && value !== '' && value !== 'all') params.set(name, value);
	});
	return params.toString();
}

export async function loadCasePage() {
	if (apiMode === 'demo' || !readSession()?.accessToken) return;
	const payload = await request(`${paths.cases}?${listQuery('cases', { status: state.filter, matter: state.matterFilter, subMatter: state.subMatterFilter, search: state.query.trim() })}`);
	state.caseRows = (payload.data || []).map(mapCase);
	state.caseRows.forEach((item) => {
		const index = cases.findIndex((entry) => entry.id === item.id);
		if (index >= 0) cases[index] = item;
		else cases.push(item);
	});
	state.paging.cases = readPage(payload, state.paging.cases.page);
	render();
}

export async function loadDocumentPage() {
	if (apiMode === 'demo' || !readSession()?.accessToken) return;
	const payload = await request(`${paths.documents}?${listQuery('documents', { status: state.filter, categoryId: state.categoryFilter, search: state.query.trim() })}`);
	state.documentRows = (payload.data || []).map(mapDocument);
	state.documentRows.forEach((item) => {
		const index = documents.findIndex((entry) => entry.id === item.id);
		if (index >= 0) documents[index] = item;
		else documents.push(item);
	});
	state.paging.documents = readPage(payload, state.paging.documents.page);
	render();
}

export async function loadAuditPage() {
	if (apiMode === 'demo' || !readSession()?.accessToken || !canAudit()) return;
	const payload = await request(`${paths.audit}?${listQuery('audit', auditFilters())}`);
	state.activity = payload.data || [];
	state.paging.audit = readPage(payload, state.paging.audit.page);
	if (payload.filtersMeta) state.auditFiltersMeta = payload.filtersMeta;
	if (payload.scope) state.auditScope = payload.scope;
	render();
}

export async function askAuditAi(question) {
	const cleaned = String(question || '').trim();
	if (cleaned.length < 3) {
		state.auditAiError = 'Escribe una pregunta de al menos 3 caracteres.';
		render();
		return;
	}
	state.auditAiQuestion = cleaned;
	state.auditAiLoading = true;
	state.auditAiError = '';
	render();
	try {
		const payload = await request(paths.auditAiSummary, {
			method: 'POST',
			body: JSON.stringify({ question: cleaned }),
		});
		state.auditAiResult = payload?.data || null;
		state.auditAiError = '';
	} catch (error) {
		state.auditAiError = error?.message || 'No se pudo generar el resumen de auditoría.';
	} finally {
		state.auditAiLoading = false;
		render();
	}
}

export async function downloadAuditExport(format = 'xlsx') {
	if (apiMode === 'demo' || !readSession()?.accessToken || !canAudit()) return;
	const params = new URLSearchParams({ format });
	Object.entries(auditFilters()).forEach(([key, value]) => {
		if (value !== undefined && value !== null && value !== '' && value !== 'all') params.set(key, value);
	});
	const response = await fetch(`${apiBase}${paths.auditExport}?${params.toString()}`, {
		headers: apiHeaders({ Accept: format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
	});
	if (response.status === 401) { clearSession(); showAuth(true); return; }
	if (!response.ok) throw new Error(await errorDetail(response));
	const blob = await response.blob();
	const dateStamp = new Date().toISOString().slice(0, 10);
	const ext = format === 'pdf' ? 'pdf' : 'xlsx';
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = `auditoria-legalcloud-${dateStamp}.${ext}`;
	document.body.appendChild(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function triggerPeriodicAuditSummary(periodo = 'daily') {
	if (apiMode === 'demo' || !readSession()?.accessToken) return;
	state.auditPeriodicBusy = true;
	render();
	try {
		const payload = await request(paths.auditPeriodicSummary, {
			method: 'POST',
			body: JSON.stringify({ periodo }),
		});
		state.auditPeriodicResult = payload?.data || null;
		await refreshUnreadCount();
		paintChrome();
		toast(
			periodo === 'weekly'
				? 'Resumen semanal generado y enviado como notificación.'
				: 'Resumen diario generado y enviado como notificación.',
		);
	} catch (error) {
		toast(error?.message || 'No se pudo generar el resumen periódico.');
	} finally {
		state.auditPeriodicBusy = false;
		render();
	}
}

export async function loadNotificationPage() {
	if (apiMode === 'demo' || !readSession()?.accessToken) return;
	const payload = await request(`${paths.notifications}?${listQuery('notifications', { unreadOnly: state.notificationUnread ? '1' : '' })}`);
	state.notifications = payload.data || [];
	state.paging.notifications = readPage(payload, state.paging.notifications.page);
	await refreshUnreadCount();
	paintChrome();
	render();
}

export async function loadCaseDetail(id) {
	if (!id || apiMode === 'demo' || !readSession()?.accessToken) return;
	if (state.caseDetail?.id !== id) state.caseLoading = true;
	try {
		const [caseResult, documentResult] = await Promise.all([
			request(`${paths.cases}/${id}`),
			request(`${paths.documents}?caseId=${encodeURIComponent(id)}&perPage=100`),
		]);
		if (state.selectedCaseId !== id) return;
		const mapped = mapCase(caseResult.data || caseResult);
		const index = cases.findIndex((item) => item.id === mapped.id);
		if (index >= 0) cases[index] = { ...cases[index], ...mapped };
		else cases.push(mapped);
		state.caseDetail = mapped;
		state.caseDocuments = (documentResult.data || []).map(mapDocument);
		state.caseLoading = false;
		if (state.view === 'cases' && state.selectedCaseId === id) render();
	} catch {
		if (state.selectedCaseId !== id) return;
		state.caseDetail = null;
		state.caseDocuments = null;
		state.caseLoading = false;
		if (state.view === 'cases') render();
	}
}

export async function loadApiCollections() {
	if (apiMode === 'demo' || !readSession()?.accessToken) return;
	state.selectedCaseId = caseIdFromPath() || state.selectedCaseId;
	const [caseResult, documentResult, userResult, dashboardResult, auditResult, notificationResult, categoryResult, organizationResult, meResult] = await Promise.allSettled([
		request(`${paths.cases}?${listQuery('cases', { status: state.filter, matter: state.matterFilter, subMatter: state.subMatterFilter, search: state.query.trim() })}`), request(`${paths.documents}?${listQuery('documents', { status: state.filter, categoryId: state.categoryFilter, search: state.query.trim() })}`), canManageUsers() ? request(`${paths.users}?perPage=100`) : Promise.resolve({ data: [] }), request(paths.dashboard), canAudit() ? request(`${paths.audit}?${listQuery('audit', auditFilters())}`) : Promise.resolve({ data: [] }), request(`${paths.notifications}?${listQuery('notifications', { unreadOnly: state.notificationUnread ? '1' : '' })}`), can('categories.read') ? request(paths.categories) : Promise.resolve({ data: [] }), request(paths.organization), request(paths.me),
	]);
	if (caseResult.status === 'rejected' && documentResult.status === 'rejected') {
		toast('No se pudo conectar con el API. Revisa la sesión y el backend.');
		return;
	}
	if (caseResult.status === 'fulfilled') {
		state.caseRows = (caseResult.value.data || []).map(mapCase);
		state.paging.cases = readPage(caseResult.value, state.paging.cases.page);
		cases.splice(0, cases.length, ...state.caseRows);
	}
	if (userResult.status === 'fulfilled') users.splice(0, users.length, ...(userResult.value.data || []).map((item) => ({
		id: item.id, initials: initials(item.name), name: item.name, email: item.email, role: roleLabel[item.role] || item.role, roleId: item.role,
		statusId: item.status, status: item.status === 'active' ? 'Activo' : item.status === 'invited' ? 'Invitado' : 'Suspendido',
	})));
	if (caseResult.status === 'fulfilled') cases.forEach((item) => { item.owner = users.find((user) => user.id === item.ownerId)?.name || 'Equipo legal'; });
	if (documentResult.status === 'fulfilled') {
		state.documentRows = (documentResult.value.data || []).map(mapDocument);
		state.paging.documents = readPage(documentResult.value, state.paging.documents.page);
		documents.splice(0, documents.length, ...state.documentRows);
	}
	if (meResult.status === 'fulfilled' && meResult.value?.user) {
		const user = { ...meResult.value.user, home: meResult.value.home || state.user?.home || '/dashboard' };
		state.user = user;
		if (meResult.value.organization) state.organization = { ...state.organization, ...meResult.value.organization };
		const session = readSession();
		if (session) writeSession({ ...session, user, organization: state.organization });
	}
	if (organizationResult.status === 'fulfilled' && organizationResult.value?.data) {
		state.organization = { ...state.organization, ...organizationResult.value.data };
		const session = readSession();
		if (session) writeSession({ ...session, organization: state.organization });
	}
	state.metrics = dashboardResult.status === 'fulfilled' ? dashboardResult.value : state.metrics;
	if (auditResult.status === 'fulfilled') {
		state.activity = auditResult.value.data || [];
		state.paging.audit = readPage(auditResult.value, state.paging.audit.page);
		if (auditResult.value.filtersMeta) state.auditFiltersMeta = auditResult.value.filtersMeta;
		if (auditResult.value.scope) state.auditScope = auditResult.value.scope;
	}
	if (notificationResult.status === 'fulfilled') {
		state.notifications = notificationResult.value.data || [];
		state.paging.notifications = readPage(notificationResult.value, state.paging.notifications.page);
	}
	if (categoryResult.status === 'fulfilled') categories.splice(0, categories.length, ...(categoryResult.value.data || []));
	try {
		const [catalogCases, catalogDocuments] = await Promise.all([
			request(`${paths.cases}?perPage=100`),
			request(`${paths.documents}?perPage=100`),
		]);
		cases.splice(0, cases.length, ...(catalogCases.data || []).map(mapCase));
		documents.splice(0, documents.length, ...(catalogDocuments.data || []).map(mapDocument));
		state.documentRows = (state.documentRows || []).map((doc) => ({
			...doc,
			caseName: cases.find((item) => item.id === doc.caseId)?.title || doc.caseName,
		}));
	} catch { /* Las listas paginadas siguen disponibles. */ }
	await refreshUnreadCount();
	paintChrome();
	if (state.selectedCaseId) {
		await loadCaseDetail(state.selectedCaseId);
	}
	if (state.view === 'assistant') {
		try { await loadConversations(); } catch { /* La lista se vuelve a pedir al abrir el asistente. */ }
	}
	render();
}
