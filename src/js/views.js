import { refreshAssistantPreview } from './assistant-preview';
import { icon, drawIcons } from './icons';
import { emphasize, escapeHtml, formatWhen, initials, pill, renderChatMarkdown } from './format';
import {
    allSubMatters, allowedViews, apiMode, can, canCustomizeAppearance, canManageUsers, caseMatters, cases, categories, content, documents, findMatter, findSubMatter, roleDescription, roleLabel, state, subMattersFor, users, viewNames,
} from './store';

export function heading(eyebrow, title, subtitle, actions = '') { return `<div class="page-heading"><div><p class="eyebrow">${eyebrow}</p><h1>${title}</h1><p>${subtitle}</p></div><div class="heading-actions">${actions}</div></div>`; }
export function listPager(key) {
	const meta = state.paging?.[key];
	if (apiMode === 'demo' || !meta || meta.lastPage <= 1) return '';
	return `<nav class="list-pager" aria-label="Páginas"><button class="button button-quiet" type="button" data-page-key="${key}" data-page-dir="prev" ${meta.page <= 1 ? 'disabled' : ''}>Anterior</button><span>${meta.page} de ${meta.lastPage} · ${meta.total}</span><button class="button button-quiet" type="button" data-page-key="${key}" data-page-dir="next" ${meta.page >= meta.lastPage ? 'disabled' : ''}>Siguiente</button></nav>`;
}
export const actions = () => `${can('documents.write') ? `<button class="button button-quiet" data-action="upload">${icon('upload')}<span>Cargar documento</span></button>` : ''}${can('cases.write') ? `<button class="button button-primary" data-action="new-case">${icon('filePlus')}<span>Nuevo expediente</span></button>` : ''}`;
export function rows(list) {
	if (!list.length) return '<tr><td colspan="6"><div class="empty-state">No hay documentos para mostrar.</div></td></tr>';
	const categoryName = (doc) => categories.find((item) => item.id === doc.categoryId)?.name || 'Sin categoría';
	return list.map((doc) => `<tr><td><div class="file-cell"><span class="file-type ${doc.type === 'DOCX' ? 'doc' : doc.type === 'XLS' ? 'img' : ''}">${escapeHtml(doc.type)}</span><span class="file-copy"><strong>${escapeHtml(doc.title)}</strong><small>${escapeHtml(doc.caseName || doc.caseId)}</small></span></div></td><td>${escapeHtml(categoryName(doc))}</td><td>${pill(doc.status)}</td><td>${escapeHtml(doc.date || 'Hoy')}</td><td>${escapeHtml(doc.size || '—')}</td><td><button class="icon-button" type="button" aria-label="Más opciones" aria-haspopup="menu" data-document-menu="${escapeHtml(doc.id)}">${icon('more')}</button></td></tr>`).join('');
}
function activityChart(series, note) {
	const days = Array.isArray(series) && series.length ? series : [];
	const max = Math.max(1, ...days.map((day) => Math.max(day.documents || 0, day.processing || 0)));
	const bars = days.map((day) => {
		const uploaded = day.documents ? Math.max(8, Math.round((day.documents / max) * 100)) : 4;
		const processed = day.processing ? Math.max(8, Math.round((day.processing / max) * 100)) : 4;
		return `<div class="chart-day"><div class="chart-bars"><span class="chart-bar" style="height:${uploaded}%"></span><span class="chart-bar alt" style="height:${processed}%"></span></div>${escapeHtml(day.label || '')}</div>`;
	}).join('');
	return `<section class="panel activity-panel"><div class="panel-heading"><div><h2>Actividad documental</h2><p>${note}</p></div><button class="panel-link" data-nav="documents">Ver documentos ${icon('arrowRight')}</button></div><div class="activity-chart" role="img" aria-label="Documentos cargados y procesos de los últimos 7 días">${bars}</div><div class="chart-legend"><span class="legend-item"><span class="legend-dot"></span>Documentos cargados</span><span class="legend-item"><span class="legend-dot alt"></span>Procesos</span></div></section>`;
}
function matterChart(matters) {
	const rows = (Array.isArray(matters) ? matters : []).filter((row) => (row.total || 0) > 0);
	if (!rows.length) return '';
	const max = Math.max(1, ...rows.map((row) => row.total || 0));
	const nameOf = (id) => caseMatters.find((item) => item.id === id)?.name || 'Sin categoría';
	const bars = rows.map((row) => `<div class="matter-bar"><span>${escapeHtml(nameOf(row.matter))}</span><span class="matter-bar-track"><span style="width:${Math.round(((row.total || 0) / max) * 100)}%"></span></span><strong>${row.total}</strong></div>`).join('');
	const link = allowedViews().includes('categories') ? `<button class="panel-link" data-nav="categories">Ver categorías ${icon('arrowRight')}</button>` : '';
	return `<section class="panel"><div class="panel-heading"><div><h2>Expedientes por categoría</h2><p>Cuántos expedientes hay de cada tipo.</p></div>${link}</div><div class="matter-bars">${bars}</div></section>`;
}
export function renderLiveDashboard() {
	const metrics = state.metrics || {};
	const indexed = metrics.documents?.indexed ?? documents.filter((doc) => doc.status === 'indexed').length;
	const queued = Math.max(metrics.processing?.queued || 0, metrics.documents?.pendingOcr || 0);
	const failed = metrics.processing?.failed || 0;
	const allowed = new Set(allowedViews());
	const activity = state.activity.length ? state.activity.map((event) => {
		const actor = users.find((user) => user.id === event.actorId)?.name || 'Usuario';
		return `<div class="activity-item"><span class="activity-marker">${icon('activity')}</span><div class="activity-copy"><p><strong>${escapeHtml(actor)}</strong> ${escapeHtml(event.action)}</p><small>${escapeHtml(formatWhen(event.occurredAt))}</small></div></div>`;
	}).join('') : '<div class="empty-state">Todavía no hay actividad registrada.</div>';
	const thirdKpi = can('documents.process')
		? `<button class="kpi" type="button" data-nav="ocr"><div class="kpi-label">Extracción en cola<span class="kpi-icon coral">${icon('scan')}</span></div><div class="kpi-value">${String(queued).padStart(2, '0')}</div><div class="kpi-caption">${failed} con error · ver procesamiento</div></button>`
		: can('assistant.use')
			? `<button class="kpi" type="button" data-nav="assistant"><div class="kpi-label">Asistente IA<span class="kpi-icon">${icon('sparkles')}</span></div><div class="kpi-value">IA</div><div class="kpi-caption">Consultar con fuentes autorizadas</div></button>`
			: allowed.has('categories')
				? `<button class="kpi" type="button" data-nav="categories"><div class="kpi-label">Categorías<span class="kpi-icon">${icon('folder')}</span></div><div class="kpi-value">${Array.isArray(metrics.cases?.matters) ? metrics.cases.matters.filter((item) => item.matter && item.total > 0).length : new Set(cases.map((item) => item.matter).filter(Boolean)).size}</div><div class="kpi-caption">con expedientes · ver resumen</div></button>`
				: can('search.use')
					? `<button class="kpi" type="button" data-nav="search"><div class="kpi-label">Búsqueda<span class="kpi-icon">${icon('search')}</span></div><div class="kpi-value">${documents.length}</div><div class="kpi-caption">consultar documentos autorizados</div></button>`
					: `<button class="kpi" type="button" data-nav="documents"><div class="kpi-label">Biblioteca<span class="kpi-icon">${icon('file')}</span></div><div class="kpi-value">${documents.length}</div><div class="kpi-caption">consultar documentos autorizados</div></button>`;
	const activityPanel = allowed.has('audit') ? `<section class="panel"><div class="panel-heading"><div><h2>Actividad reciente</h2><p>Operaciones registradas en tu espacio</p></div><button class="panel-link" data-nav="audit">Ver auditoría ${icon('arrowRight')}</button></div><div class="activity-list">${activity}</div></section>` : '';
	const processingPanel = can('documents.process') ? `<section class="panel"><div class="panel-heading"><div><h2>Procesamiento</h2><p>Estado real de la cola. Un error no se muestra como terminado.</p></div></div><div class="processing-row"><span class="processing-symbol">${icon('scan')}</span><span class="processing-copy"><strong>Extracción de texto</strong><small>${queued ? 'Documentos en proceso' : failed ? 'Hay extracciones con error' : 'Sin pendientes'}</small></span><span class="processing-count">${String(queued).padStart(2, '0')}</span></div><div class="processing-row"><span class="processing-symbol">${icon('sparkles')}</span><span class="processing-copy"><strong>Texto extraído</strong><small>Disponible para consulta. La indexación semántica depende del proveedor.</small></span><span class="processing-count">${indexed}</span></div></section>` : '';
	const summary = can('cases.write') || can('documents.write') ? 'Revisa el estado de tus expedientes o abre una sección desde las tarjetas.' : 'Consulta los expedientes y documentos autorizados. Tu rol no modifica el archivo.';
	const charts = `${Array.isArray(metrics.activity) ? activityChart(metrics.activity, 'Documentos cargados y procesos de los últimos 7 días.') : ''}${matterChart(metrics.cases?.matters)}`;
	content().innerHTML = `${heading('Espacio de trabajo', `Hola, ${escapeHtml((state.user?.name || 'equipo').split(' ')[0])}`, summary, actions())}
	<section class="kpi-grid"><button class="kpi" type="button" data-nav="cases"><div class="kpi-label">Expedientes<span class="kpi-icon">${icon('folder')}</span></div><div class="kpi-value">${metrics.cases?.total ?? cases.length}</div><div class="kpi-caption">${metrics.cases?.open || 0} abiertos · ver lista</div></button><button class="kpi" type="button" data-nav="documents"><div class="kpi-label">Documentos indexados<span class="kpi-icon amber">${icon('file')}</span></div><div class="kpi-value">${indexed}</div><div class="kpi-caption">${metrics.documents?.total ?? documents.length} en total · ver biblioteca</div></button>${thirdKpi}<button class="kpi" type="button" data-nav="notifications"><div class="kpi-label">Notificaciones<span class="kpi-icon">${icon('bell')}</span></div><div class="kpi-value">${state.unreadCount || 0}</div><div class="kpi-caption">sin leer · ver avisos</div></button></section>
	<div class="dashboard-grid is-single"><div class="content-column">${charts}<section class="panel"><div class="panel-heading"><div><h2>Documentos recientes</h2><p>Últimos archivos de tu organización</p></div><button class="panel-link" data-nav="documents">Ver biblioteca ${icon('arrowRight')}</button></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Documento</th><th>Categoría</th><th>Estado</th><th>Fecha</th><th>Tamaño</th><th></th></tr></thead><tbody>${rows(documents.slice(0, 4))}</tbody></table></div></section>${activityPanel}${processingPanel}</div></div>`;
}
export function dashboard() {
	if (apiMode !== 'demo') return renderLiveDashboard();
	content().innerHTML = `${heading('JUEVES, 16 DE OCTUBRE DE 2026', 'Buenos días, Mariana', 'Elige una tarjeta para entrar a esa sección, o usa los botones para crear y cargar.', actions())}
	<section class="kpi-grid"><button class="kpi" type="button" data-nav="cases"><div class="kpi-label">Expedientes activos<span class="kpi-icon">${icon('folder')}</span></div><div class="kpi-value">24 <span class="kpi-trend">↗ 12%</span></div><div class="kpi-caption">vs. mes anterior · ver expedientes</div></button><button class="kpi" type="button" data-nav="documents"><div class="kpi-label">Documentos indexados<span class="kpi-icon amber">${icon('file')}</span></div><div class="kpi-value">1.284 <span class="kpi-trend">↗ 8,4%</span></div><div class="kpi-caption">92 documentos este mes · ver biblioteca</div></button><button class="kpi" type="button" data-nav="documents"><div class="kpi-label">Procesos OCR<span class="kpi-icon coral">${icon('scan')}</span></div><div class="kpi-value">07 <span class="kpi-trend down">2 pendientes</span></div><div class="kpi-caption">tiempo medio: 34 segundos · ver documentos</div></button><button class="kpi" type="button" data-nav="assistant"><div class="kpi-label">Consultas a Legal AI<span class="kpi-icon">${icon('sparkles')}</span></div><div class="kpi-value">186 <span class="kpi-trend">↗ 18%</span></div><div class="kpi-caption">esta semana · abrir asistente</div></button></section>
	<div class="dashboard-grid is-single"><div class="content-column">
		${activityChart([{label:'Lun',documents:4,processing:2},{label:'Mar',documents:7,processing:3},{label:'Mié',documents:5,processing:6},{label:'Jue',documents:8,processing:4},{label:'Vie',documents:6,processing:3},{label:'Sáb',documents:2,processing:1},{label:'Dom',documents:2,processing:1}], 'Documentos procesados durante los últimos 7 días')}
		<section class="panel"><div class="panel-heading"><div><h2>Documentos recientes</h2><p>Últimos archivos añadidos a tu organización</p></div><button class="panel-link" data-nav="documents">Ver biblioteca ${icon('arrowRight')}</button></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Documento</th><th>Categoría</th><th>Estado</th><th>Fecha</th><th>Tamaño</th><th></th></tr></thead><tbody>${rows(documents.slice(0,4))}</tbody></table></div></section>
		<section class="panel"><div class="panel-heading"><div><h2>Actividad reciente</h2><p>Operaciones registradas en tu espacio</p></div><button class="panel-link" data-nav="audit">Ver auditoría ${icon('arrowRight')}</button></div><div class="activity-list"><div class="activity-item"><span class="activity-marker">${icon('upload')}</span><div class="activity-copy"><p><strong>Mariana García</strong> cargó Resolución 118/2024</p><small>Expediente EXP-2024-018 · hace 12 min</small></div></div><div class="activity-item"><span class="activity-marker">${icon('sparkles')}</span><div class="activity-copy"><p><strong>Lucía Torres</strong> consultó al asistente Legal AI</p><small>3 fuentes citadas · hace 48 min</small></div></div><div class="activity-item"><span class="activity-marker">${icon('check')}</span><div class="activity-copy"><p><strong>Diego Navarro</strong> cerró la revisión documental</p><small>Expediente EXP-2024-011 · hace 2 h</small></div></div></div></section>
		<section class="panel"><div class="panel-heading"><div><h2>Procesamiento</h2><p>Estado de la cola documental</p></div><button class="icon-button" aria-label="Ver documentos" data-nav="documents">${icon('arrowRight')}</button></div><div class="processing-row"><span class="processing-symbol">${icon('scan')}</span><span class="processing-copy"><strong>Extracción OCR</strong><small>2 documentos en cola</small></span><span class="processing-count">02</span></div><div class="processing-row"><span class="processing-symbol">${icon('sparkles')}</span><span class="processing-copy"><strong>Indexación semántica</strong><small>Todo al día</small></span><span class="processing-count">00</span></div></section>
	</div></div>`;
}
const caseStatusLabel = { draft: 'Borrador', open: 'Abierto', in_review: 'En revisión', closed: 'Cerrado', archived: 'Archivado' };
function renderCaseDetail(caseId) {
	const back = '<button class="button button-quiet" type="button" data-nav="cases">Volver a la lista</button>';
	const item = state.caseDetail?.id === caseId ? state.caseDetail : (state.caseRows || []).find((entry) => entry.id === caseId) || cases.find((entry) => entry.id === caseId);
	if (!item) {
		if (state.caseLoading) {
			content().innerHTML = `${heading('Expedientes','Expediente','Cargando el expediente.', back)}<section class="panel"><div class="empty-state">Cargando expediente…</div></section>`;
			return;
		}
		content().innerHTML = `${heading('Expedientes','Expediente','Ese expediente no está en la página actual o no tienes acceso.', back)}<section class="panel"><div class="empty-state">Vuelve a la lista y ábrelo desde ahí.</div></section>`;
		return;
	}
	const matterName = findMatter(item.matter)?.name || 'Sin categoría';
	const subMatterObj = findSubMatter(item.subMatter);
	const showingLoadedCase = state.caseDetail?.id === caseId;
	const docs = showingLoadedCase ? (state.caseDocuments || []) : (state.caseLoading ? [] : documents.filter((doc) => doc.caseId === caseId));
	const documentRows = state.caseLoading && !showingLoadedCase
		? '<tr><td colspan="6"><div class="empty-state">Cargando documentos…</div></td></tr>'
		: rows(docs);
	content().innerHTML = `${heading('Expedientes', escapeHtml(item.title), escapeHtml(item.description || 'Documentos, estado y responsable de este expediente.'), back)}<section class="panel case-detail"><p class="case-detail-meta"><span>${escapeHtml(item.reference || 'Sin referencia')}</span><span>${escapeHtml(matterName)}</span>${subMatterObj ? `<span title="${escapeHtml(subMatterObj.description)}">${escapeHtml(subMatterObj.name)}</span>` : ''}<span>${escapeHtml(caseStatusLabel[item.status] || item.status || 'Sin estado')}</span><span>${escapeHtml(item.owner || 'Equipo legal')}</span><span>${state.caseLoading && !showingLoadedCase ? '…' : docs.length} documentos</span></p><div class="table-wrap"><table class="data-table"><thead><tr><th>Documento</th><th>Categoría</th><th>Estado</th><th>Fecha</th><th>Tamaño</th><th></th></tr></thead><tbody>${documentRows}</tbody></table></div></section>`;
}
export function renderCases() {
	if (state.selectedCaseId) return renderCaseDetail(state.selectedCaseId);
	const matterName = (id) => findMatter(id)?.name || '';
	const subMatterName = (id) => findSubMatter(id)?.name || '';
	const matterFilter = state.matterFilter || 'all';
	const subMatterFilter = state.subMatterFilter || 'all';
	const matchesMatter = (item) => matterFilter === 'all' || (matterFilter === 'none' ? !item.matter : item.matter === matterFilter);
	const matchesSubMatter = (item) => subMatterFilter === 'all' || (subMatterFilter === 'none' ? !item.subMatter : item.subMatter === subMatterFilter);
	const list = apiMode === 'demo'
		? cases.filter((item) => `${item.title} ${item.reference} ${item.owner} ${matterName(item.matter)} ${subMatterName(item.subMatter)}`.toLowerCase().includes(state.query.toLowerCase()) && (state.filter === 'all' || item.status === state.filter) && matchesMatter(item) && matchesSubMatter(item))
		: (state.caseRows || []);
	const matterOptions = caseMatters.map((matter) => `<option value="${matter.id}">${escapeHtml(matter.name)}</option>`).join('') + ((cases.some((item) => !item.matter) || matterFilter === 'none') ? '<option value="none">Sin categoría</option>' : '');
	const subMatterFilterOptions = matterFilter !== 'all' && matterFilter !== 'none'
		? subMattersFor(matterFilter).map((sub) => `<option value="${sub.id}">${escapeHtml(sub.name)}</option>`).join('')
		: caseMatters.map((matter) => `<optgroup label="${escapeHtml(matter.name)}">${matter.submatters.map((sub) => `<option value="${sub.id}">${escapeHtml(sub.name)}</option>`).join('')}</optgroup>`).join('');
	const statusCell = (item) => can('cases.write') ? `<select class="filter-select" aria-label="Estado del expediente" data-case-status="${escapeHtml(item.id)}">${[['draft','Borrador'],['open','Abierto'],['in_review','En revisión'],['closed','Cerrado'],['archived','Archivado']].map(([value,label])=>`<option value="${value}"${item.status===value?' selected':''}>${label}</option>`).join('')}</select>` : pill(item.status);
	const matterCell = (item) => can('cases.write') ? `<select class="filter-select matter-select" aria-label="Categoría principal del expediente" data-case-matter="${escapeHtml(item.id)}"><option value="">Sin categoría</option>${caseMatters.map((matter) => `<option value="${matter.id}"${item.matter===matter.id?' selected':''}>${escapeHtml(matter.name)}</option>`).join('')}</select>` : escapeHtml(matterName(item.matter) || 'Sin categoría');
	const subMatterCell = (item) => {
		const subList = subMattersFor(item.matter);
		const currentSub = findSubMatter(item.subMatter);
		if (!can('cases.write')) return escapeHtml(currentSub?.name || 'Sin subcategoría');
		if (!item.matter || !subList.length) {
			return `<select class="filter-select submatter-select" aria-label="Subcategoría del expediente" data-case-submatter="${escapeHtml(item.id)}" disabled><option value="">Elige categoría</option></select>`;
		}
		return `<select class="filter-select submatter-select" aria-label="Subcategoría del expediente" title="${escapeHtml(currentSub?.description || 'Selecciona una subcategoría')}" data-case-submatter="${escapeHtml(item.id)}"><option value="">Sin subcategoría</option>${subList.map((sub) => `<option value="${sub.id}"${item.subMatter===sub.id?' selected':''}>${escapeHtml(sub.name)}</option>`).join('')}</select>`;
	};
	const deleteCell = (item) => can('cases.write') ? `<td class="row-action"><button class="icon-button icon-button-danger" type="button" aria-label="Eliminar expediente" title="Eliminar expediente" data-action="delete-case" data-case-id="${escapeHtml(item.id)}" data-case-title="${escapeHtml(item.title)}">${icon('trash')}</button></td>` : '';
	const columns = can('cases.write') ? 8 : 7;
	const caseTitle = (item) => `<button class="link-button" type="button" data-open-case="${escapeHtml(item.id)}">${escapeHtml(item.title)}</button>`;
	content().innerHTML = `${heading('Gestión documental','Expedientes', can('cases.write') ? 'Organiza los asuntos por categoría principal y subcategoría jurídica.' : 'Consulta los expedientes a los que tienes acceso.', can('cases.write') ? `<button class="button button-primary" data-action="new-case">${icon('filePlus')}<span>Nuevo expediente</span></button>` : '')}<div class="list-toolbar"><label class="list-search">${icon('search')}<input type="search" placeholder="Buscar expediente o referencia" aria-label="Buscar expediente" data-list-search value="${escapeHtml(state.query)}"></label><select class="filter-select" aria-label="Filtrar por categoría" data-matter-filter><option value="all">Todas las categorías</option>${matterOptions}</select><select class="filter-select" aria-label="Filtrar por subcategoría" data-submatter-filter><option value="all">Todas las subcategorías</option>${subMatterFilterOptions}</select><select class="filter-select" aria-label="Filtrar por estado" data-status-filter><option value="all">Todos los estados</option><option value="open">Abierto</option><option value="in_review">En revisión</option><option value="draft">Borrador</option><option value="closed">Cerrado</option></select></div><section class="panel list-panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>Expediente</th><th>Categoría</th><th>Subcategoría</th><th>Estado</th><th>Documentos</th><th>Responsable</th><th>Última actividad</th>${can('cases.write') ? '<th></th>' : ''}</tr></thead><tbody>${list.length?list.map((item)=>`<tr><td><div class="file-copy"><strong>${caseTitle(item)}</strong><small class="case-reference">${escapeHtml(item.reference)}</small></div></td><td>${matterCell(item)}</td><td>${subMatterCell(item)}</td><td>${statusCell(item)}</td><td>${item.documents}</td><td><span class="owner-chip"><span class="owner-avatar">${initials(item.owner)}</span>${escapeHtml(item.owner)}</span></td><td>${escapeHtml(item.updated)}</td>${deleteCell(item)}</tr>`).join(''):`<tr><td colspan="${columns}"><div class="empty-state">No se encontraron expedientes.</div></td></tr>`}</tbody></table></div>${listPager('cases')}</section>`;
	content().querySelector('[data-status-filter]').value = state.filter;
	content().querySelector('[data-matter-filter]').value = matterFilter;
	content().querySelector('[data-submatter-filter]').value = subMatterFilter;
}
export function renderDocuments() {
	const list = apiMode === 'demo'
		? documents.filter((doc) => `${doc.title} ${doc.caseName} ${doc.owner}`.toLowerCase().includes(state.query.toLowerCase()) && (state.filter === 'all' || doc.status === state.filter) && (state.categoryFilter === 'all' || doc.categoryId === state.categoryFilter))
		: (state.documentRows || []);
	const categoryOptions = categories.map((category) => `<option value="${escapeHtml(category.id)}">${escapeHtml(category.name)}</option>`).join('');
	content().innerHTML = `${heading('Biblioteca','Documentos', can('documents.write') ? 'Versiones, metadatos y procesamiento de toda tu organización.' : 'Consulta y descarga los documentos autorizados de tu organización.', can('documents.write') ? `<button class="button button-primary" data-action="upload">${icon('upload')}<span>Cargar documento</span></button>` : '')}<div class="list-toolbar"><label class="list-search">${icon('search')}<input type="search" placeholder="Buscar por nombre o expediente" aria-label="Buscar documentos" data-list-search value="${escapeHtml(state.query)}"></label><select class="filter-select" aria-label="Filtrar documentos" data-status-filter><option value="all">Todos los estados</option><option value="indexed">Indexado</option><option value="stored">Guardado</option><option value="processing">Procesando</option><option value="failed">Con error</option><option value="review">En revisión</option></select>${can('categories.read') ? `<select class="filter-select" aria-label="Filtrar por categoría" data-category-filter><option value="all">Todas las categorías</option>${categoryOptions}</select>` : ''}</div><section class="panel list-panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>Documento</th><th>Categoría</th><th>Estado</th><th>Fecha</th><th>Tamaño</th><th></th></tr></thead><tbody>${rows(list)}</tbody></table></div>${listPager('documents')}</section>`;
	content().querySelector('[data-status-filter]').value = state.filter;
	const categoryFilter = content().querySelector('[data-category-filter]');
	if (categoryFilter) categoryFilter.value = state.categoryFilter;
}
const searchMatchLabel = {
	exact: 'Coincidencia exacta',
	semantic: 'Relación por significado',
	hybrid: 'Coincidencia híbrida',
};

export function renderSearch() {
	const query = state.query.trim();
	const results = Array.isArray(state.searchHits) ? state.searchHits : [];
	const categoryOptions = categories.map((category) => `<option value="${escapeHtml(category.id)}"${state.categoryFilter === category.id ? ' selected' : ''}>${escapeHtml(category.name)}</option>`).join('');
	const cards = !query
		? '<div class="empty-state">Escribe un nombre, un DNI, un número de expediente, una fecha o una pregunta. La búsqueda usa el texto autorizado de tu organización.</div>'
		: results.length
			? results.map((doc) => {
				const label = searchMatchLabel[doc.match] || 'Coincidencia';
				const relevance = typeof doc.score === 'number' ? `Relevancia ${Math.round(doc.score * 100)}%` : label;
				const version = doc.currentVersion?.versionNumber ? `Versión ${doc.currentVersion.versionNumber}` : 'Documento';
				const marks = [...(doc.highlights || []), ...query.split(/\s+/)];
				const title = emphasize(doc.title || 'Documento', marks);
				const excerpt = doc.excerpt
					? emphasize(doc.excerpt, marks)
					: escapeHtml('El archivo coincidió por su ficha. Todavía no tiene texto extraído para mostrar un fragmento.');
				return `<article class="search-result"><div class="result-meta"><span class="file-type">${escapeHtml(doc.type || 'PDF')}</span><span>${escapeHtml(doc.caseName || 'Expediente')}</span><span>·</span><span>${escapeHtml(version)}</span></div><h3><button class="search-open" type="button" data-search-open="${escapeHtml(doc.id || '')}">${title}</button></h3><p>${excerpt}</p><div class="result-footer">${icon('file')}Página ${doc.page || '—'}<span>·</span>${escapeHtml(label)}<span>·</span>${escapeHtml(relevance)}${doc.caseId ? `<button class="button button-quiet" type="button" data-open-case="${escapeHtml(doc.caseId)}">Abrir expediente</button>` : ''}</div></article>`;
			}).join('')
			: '<div class="empty-state">No hay fragmentos autorizados para esa consulta.</div>';
	const caseOptions = cases.map((item) => `<option value="${escapeHtml(item.id)}"${state.searchCaseId === item.id ? ' selected' : ''}>${escapeHtml(item.reference || item.title)}</option>`).join('');
	const total = state.paging?.search?.total;
	content().innerHTML = `${heading('Búsqueda','Encuentra lo importante','Combina palabras exactas (nombres, referencias, fechas) con el sentido del texto. Solo ves documentos de tu organización.')}<form data-search-form><div class="search-hero">${icon('search')}<input name="query" type="search" placeholder="Ej. plazo para contestar, cláusula o nombre de una parte" aria-label="Consulta de búsqueda" value="${escapeHtml(query)}"><button class="button button-primary" type="submit">${icon('search')}<span>Buscar</span></button></div><div class="search-filters"><select name="caseId" aria-label="Filtrar por expediente"><option value="">Todos los expedientes</option>${caseOptions}</select><select name="mode" aria-label="Modo de búsqueda"><option value="hybrid"${state.searchMode === 'hybrid' ? ' selected' : ''}>Híbrida</option><option value="keyword"${state.searchMode === 'keyword' ? ' selected' : ''}>Palabras</option><option value="semantic"${state.searchMode === 'semantic' ? ' selected' : ''}>Significado</option></select>${can('categories.read') ? `<select name="categoryId" aria-label="Filtrar por categoría"><option value="">Todas las categorías</option>${categoryOptions}</select>` : ''}</div></form><div class="search-results"><p class="eyebrow">${query ? `${total || results.length} resultados` : 'Resultados'}</p>${cards}${listPager('search')}</div>`;
}
function citationParagraphs(detail) {
	return String(detail || '')
		.split(/\n{2,}/)
		.map((part) => part.trim())
		.filter(Boolean)
		.slice(0, 4);
}
const analysisActions = [
	{ prompt: '¿Cuál es el resumen de este expediente?', title: 'Resumen', detail: 'Hechos y antecedentes', icon: 'file' },
	{ prompt: '¿Quiénes son las partes?', title: 'Partes', detail: 'Quienes intervienen', icon: 'users' },
	{ prompt: '¿Qué documentos sostienen el asunto?', title: 'Documentos clave', detail: 'Anexos y pruebas', icon: 'balance' },
	{ prompt: '¿Hay contradicciones entre los documentos?', title: 'Contradicciones', detail: 'Comparar versiones y dichos', icon: 'search' },
];
const moreAnalysisActions = [
	{ prompt: '¿Qué dijo cada parte?', title: 'Dichos de las partes' },
	{ prompt: '¿Cuál es la cronología?', title: 'Cronología' },
	{ prompt: '¿Qué se pide en los escritos?', title: 'Pretensiones' },
	{ prompt: '¿Qué fundamentos tiene la decisión o el contrato?', title: 'Fundamentos' },
	{ prompt: '¿Qué actuaciones están pendientes?', title: 'Pendientes' },
	{ prompt: '¿Qué normas se mencionan?', title: 'Normas' },
];
function citationAttrs(citation) {
	const page = citation.page ?? '';
	return `data-citation-open data-document-id="${escapeHtml(citation.documentId || '')}" data-version-id="${escapeHtml(citation.versionId || '')}" data-page="${escapeHtml(String(page))}"`;
}
function linkCitationBadges(html, citations) {
	return html.replace(/\[S(\d+)\]/g, (match, number) => {
		const citation = citations.find((item) => String(item.reference) === String(number)) || citations[Number(number) - 1];
		if (!citation) return match;
		return `<button class="citation-badge" type="button" ${citationAttrs(citation)}>S${escapeHtml(number)}</button>`;
	});
}
function assistantMessageHtml(message, index) {
	if (message.role === 'user') {
		return `<div class="chat-row is-user" data-chat-index="${index}"><div class="chat-bubble user"><p>${escapeHtml(message.text)}</p></div></div>`;
	}
	if (message.status === 'processing') {
		return `<div class="chat-row is-assistant" data-chat-index="${index}"><span class="chat-avatar" aria-hidden="true">${icon('sparkles')}</span><div class="chat-bubble assistant is-processing"><div class="processing-indicator" role="status"><span class="processing-dots" aria-hidden="true"><i></i><i></i><i></i></span><div><strong>Analizando documentos</strong><small>Revisando el texto autorizado del expediente…</small></div></div></div></div>`;
	}
	const citations = message.citations || (message.citation ? [message.citation] : []);
	if (message.status === 'streaming') {
		return `<div class="chat-row is-assistant" data-chat-index="${index}"><span class="chat-avatar" aria-hidden="true">${icon('sparkles')}</span><div class="chat-bubble assistant"><div class="chat-bubble-label">Legal AI</div><div class="chat-markdown">${linkCitationBadges(renderChatMarkdown(message.text), citations)}</div></div></div>`;
	}
	const cards = citations
		.map((citation) => {
			const paragraphs = citationParagraphs(citation.detail || citation.excerpt || '');
			const title = citation.title || 'Documento';
			const page = citation.page ? `Pág. ${citation.page}` : '';
			if (!paragraphs.length && !citation.title && !citation.page) return '';
			return `<button class="citation-card" type="button" ${citationAttrs(citation)}>${icon('file')}<span><strong>${escapeHtml(title)}</strong>${page ? `<small>${escapeHtml(page)}</small>` : ''}${paragraphs.map((paragraph) => `<p class="source-quote-line">${escapeHtml(paragraph)}</p>`).join('')}</span></button>`;
		})
		.join('');
	const actions = message.status === 'failed'
		? `<div class="chat-actions"><button type="button" data-chat-action="regenerate" data-chat-index="${index}">${icon('refresh')}<span>Reintentar</span></button></div>`
		: `<div class="chat-actions"><button type="button" data-chat-action="copy" data-chat-index="${index}">${icon('copy')}<span>Copiar</span></button><button type="button" data-chat-action="export" data-chat-index="${index}">${icon('download')}<span>Exportar</span></button><button type="button" data-chat-action="regenerate" data-chat-index="${index}">${icon('refresh')}<span>Volver a generar</span></button></div>`;
	return `<div class="chat-row is-assistant" data-chat-index="${index}"><span class="chat-avatar" aria-hidden="true">${icon('sparkles')}</span><div class="chat-bubble assistant"><div class="chat-bubble-label">Legal AI</div><div class="chat-markdown">${linkCitationBadges(renderChatMarkdown(message.text), citations)}</div>${cards}${actions}</div></div>`;
}
function conversationListHtml() {
	const threads = state.conversations || [];
	const rows = threads.length
		? threads.map((item) => `<div class="conversation-row${item.id === state.conversationId ? ' is-current' : ''}"><button type="button" data-conversation-open="${escapeHtml(item.id)}">${escapeHtml(item.title || 'Consulta')}</button><button class="conversation-delete" type="button" data-conversation-delete="${escapeHtml(item.id)}" aria-label="Eliminar conversación">${icon('trash')}</button></div>`).join('')
		: '<p class="conversation-empty">Sin conversaciones anteriores.</p>';
	return `<div class="conversation-list" aria-label="Conversaciones anteriores">${rows}</div>`;
}
function analysisGridHtml(ready) {
	const cards = analysisActions.map((item) => `<button class="analysis-card" type="button" data-prompt="${escapeHtml(item.prompt)}" ${ready ? '' : 'disabled'}><span class="analysis-card-icon">${icon(item.icon)}</span><span class="analysis-card-copy"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.detail)}</small></span></button>`).join('');
	const more = moreAnalysisActions.map((item) => `<button type="button" data-prompt="${escapeHtml(item.prompt)}" ${ready ? '' : 'disabled'}>${escapeHtml(item.title)}</button>`).join('');
	return `<div class="analysis-starter"><p class="analysis-kicker">¿Qué necesitas analizar?</p><div class="analysis-grid">${cards}</div><details class="analysis-more"><summary>Otras consultas</summary><div class="analysis-more-list">${more}</div></details></div>`;
}
function assistantTreeHtml(caseQuery, documentQuery) {
	const matches = cases.filter((item) => {
		const caseText = `${item.reference || ''} ${item.title || ''}`.toLowerCase();
		if (caseText.includes(caseQuery)) return true;
		return documents.some((doc) => {
			if (doc.caseId !== item.id) return false;
			return `${doc.title || ''} ${doc.caseName || ''}`.toLowerCase().includes(caseQuery || documentQuery);
		});
	});
	if (!matches.length) {
		return '<div class="empty-state">No hay expedientes que coincidan.</div>';
	}
	return matches.map((item) => {
		const expanded = Boolean(state.assistantExpandedCases[item.id]);
		const caseDocs = documents.filter((doc) => {
			if (doc.caseId !== item.id) return false;
			return `${doc.title || ''} ${doc.caseName || ''}`.toLowerCase().includes(documentQuery);
		});
		const docsHtml = expanded
			? (caseDocs.length
				? caseDocs.map((doc) => `<button class="tree-file${doc.id === state.assistantDocumentId ? ' is-selected' : ''}" type="button" data-assistant-document="${escapeHtml(doc.id)}" data-search-text="${escapeHtml(`${doc.title || ''} ${doc.caseName || ''}`.toLowerCase())}">${icon('file')}<span>${escapeHtml(doc.title)}</span></button>`).join('')
				: '<div class="tree-empty">Sin documentos en este expediente</div>')
			: '';
		return `<div class="tree-case${item.id === state.assistantCaseId ? ' is-active' : ''}${expanded ? ' is-open' : ''}" data-search-text="${escapeHtml(`${item.reference || ''} ${item.title || ''}`.toLowerCase())}"><button class="tree-folder" type="button" data-assistant-case="${escapeHtml(item.id)}" aria-expanded="${expanded ? 'true' : 'false'}"><span class="tree-chevron">${icon('chevronRight')}</span>${icon('folder')}<span class="tree-folder-copy"><strong>${escapeHtml(item.reference || 'Expediente')}</strong><small>${escapeHtml(item.title || '')}</small></span></button><div class="tree-children">${docsHtml}</div></div>`;
	}).join('');
}
function assistantPreviewBody(selectedDocument) {
	if (!selectedDocument) {
		return `<div class="preview-empty"><span class="assistant-orb">${icon('file')}</span><h3>Vista del documento</h3><p>Selecciona un expediente y un documento en la biblioteca para leer el texto extraído aquí mientras consultas al asistente.</p></div>`;
	}
	if (state.assistantPreviewStatus === 'loading') {
		return `<div class="preview-empty"><p>Cargando texto extraído…</p></div>`;
	}
	if (state.assistantPreviewStatus === 'error') {
		return `<div class="preview-empty"><p>No se pudo cargar el texto extraído.</p></div>`;
	}
	const text = (state.assistantPreviewText || '').trim();
	if (!text) {
		return `<div class="preview-empty"><p>Este documento todavía no tiene texto extraído.</p></div>`;
	}
	return `<pre class="preview-text" data-assistant-preview-text>${escapeHtml(text)}</pre>`;
}
export function renderAssistant() {
	const caseQuery = (state.assistantCaseQuery || '').trim().toLowerCase();
	const documentQuery = (state.assistantDocumentQuery || '').trim().toLowerCase();
	const selectedCase = cases.find((item) => item.id === state.assistantCaseId);
	const selectedDocument = documents.find((doc) => doc.id === state.assistantDocumentId);
	const ready = Boolean(selectedCase && selectedDocument);
	const collapsed = Boolean(state.assistantLibraryCollapsed);
	const libraryWidth = Math.max(220, Math.min(420, Number(state.assistantLibraryWidth) || 280));
	const chatWidth = Math.max(320, Math.min(580, Number(state.assistantChatWidth) || 420));
	const caseLabel = selectedCase
		? `${selectedCase.reference || 'Expediente'}${selectedCase.title ? ` · ${selectedCase.title}` : ''}`
		: 'Sin expediente seleccionado';
	const history = state.chat.length
		? state.chat.map((message, index) => assistantMessageHtml(message, index)).join('')
		: analysisGridHtml(ready);
	const followUps = state.chat.length
		? `<div class="followup-bar"><p>Pregunta de seguimiento</p><div class="followup-chips">${analysisActions.slice(0, 3).map((item) => `<button type="button" data-prompt="${escapeHtml(item.prompt)}" ${ready && !state.assistantBusy ? '' : 'disabled'}>${escapeHtml(item.title)}</button>`).join('')}<details class="analysis-more compact"><summary>Más</summary><div class="analysis-more-list">${[...analysisActions.slice(3), ...moreAnalysisActions].map((item) => `<button type="button" data-prompt="${escapeHtml(item.prompt)}" ${ready && !state.assistantBusy ? '' : 'disabled'}>${escapeHtml(item.title)}</button>`).join('')}</div></details></div></div>`
		: '';
	const libraryPanel = collapsed
		? `<aside class="panel assistant-library is-collapsed" aria-label="Biblioteca"><button class="library-rail" type="button" data-assistant-library-toggle title="Mostrar biblioteca">${icon('panelLeft')}<span>Biblioteca</span></button></aside>`
		: `<aside class="panel assistant-library" style="width:${libraryWidth}px" data-assistant-library aria-label="Biblioteca de expedientes"><header class="library-heading"><div><p class="eyebrow">Biblioteca</p><h2>Expedientes</h2></div><button class="icon-button" type="button" data-assistant-library-toggle title="Ocultar biblioteca" aria-label="Ocultar biblioteca">${icon('chevronLeft')}</button></header><form class="picker-search" data-assistant-case-search><label class="sr-only" for="assistant-case-query">Buscar expediente o documento</label><input id="assistant-case-query" type="search" name="caseQuery" value="${escapeHtml(state.assistantCaseQuery || '')}" placeholder="Buscar expediente o documento"></form><div class="assistant-tree" data-assistant-case-list data-assistant-document-list>${assistantTreeHtml(caseQuery, documentQuery || caseQuery)}</div></aside>`;
	content().innerHTML = `<div class="assistant-workspace chat-layout" data-assistant-workspace style="--assistant-library-width:${libraryWidth}px;--assistant-chat-width:${chatWidth}px">${libraryPanel}${collapsed ? '' : '<div class="assistant-resizer" data-assistant-resize="library" role="separator" aria-orientation="vertical" aria-label="Redimensionar biblioteca"></div>'}<section class="panel assistant-preview" data-assistant-preview><header class="preview-toolbar"><div class="preview-toolbar-copy">${icon('file')}<div><strong>${ready ? escapeHtml(selectedDocument.title) : 'Documento'}</strong><small>${ready ? escapeHtml(selectedCase.reference || selectedCase.title || '') : 'Sin selección'}</small></div></div><div class="preview-toolbar-actions">${collapsed ? `<button class="button button-quiet" type="button" data-assistant-library-toggle>${icon('panelLeft')}<span>Biblioteca</span></button>` : ''}${ready ? `<button class="button button-quiet" type="button" data-document-action="pdf" data-document-id="${escapeHtml(selectedDocument.id)}">Ver en PDF</button><button class="button button-quiet" type="button" data-document-action="text" data-document-id="${escapeHtml(selectedDocument.id)}">Ver completo</button>` : ''}</div></header><div class="preview-body" data-assistant-preview-body>${assistantPreviewBody(selectedDocument)}</div></section><div class="assistant-resizer" data-assistant-resize="chat" role="separator" aria-orientation="vertical" aria-label="Redimensionar chat"></div><section class="panel chat-panel" style="width:${chatWidth}px" data-assistant-chat><header class="chat-heading analysis-heading"><div class="chat-heading-copy"><span class="assistant-orb">${icon('sparkles')}</span><div><h2>Análisis del expediente</h2><small>${escapeHtml(caseLabel)}${ready ? ` · ${escapeHtml(selectedDocument.title)}` : ''}</small></div></div><div class="chat-heading-meta">${ready ? '<span class="context-badge">Contexto activo</span>' : '<span class="context-badge is-idle">Sin contexto</span>'}<button class="button button-quiet" type="button" data-chat-clear ${state.chat.length ? '' : 'disabled'}>Nueva</button></div></header>${conversationListHtml()}<div class="chat-history" data-chat-history>${history}</div><div class="chat-footer">${followUps}<form class="chat-composer" data-chat-form><textarea name="question" rows="2" aria-label="Tu pregunta" placeholder="${ready ? 'Escribe tu consulta sobre este expediente…' : 'Selecciona un documento primero'}" ${ready && !state.assistantBusy ? 'required' : 'disabled'}></textarea><p class="composer-hint">Enter envía · Mayús+Enter salto de línea</p><div class="composer-actions"><button class="composer-icon" type="button" data-document-action="pdf" data-document-id="${ready ? escapeHtml(selectedDocument.id) : ''}" aria-label="Adjuntar vista PDF" ${ready ? '' : 'disabled'}>${icon('paperclip')}</button><button class="send-button" type="submit" aria-label="Enviar consulta" ${ready && !state.assistantBusy ? '' : 'disabled'}>${icon('send')}</button></div></form></div></section></div>`;
	requestAnimationFrame(() => {
		const historyEl = document.querySelector('[data-chat-history]');
		if (historyEl && state.chat.length) historyEl.scrollTop = historyEl.scrollHeight;
		refreshAssistantPreview(selectedDocument);
	});
}
function deleteUserButton(user) {
	if (!canManageUsers() || (state.user?.id && user.id === state.user.id)) return '';
	if (user.statusId === 'suspended' || user.status === 'Suspendido') return `<button class="button button-quiet" type="button" data-action="reactivate-user" data-user-id="${escapeHtml(user.id || '')}" data-user-name="${escapeHtml(user.name)}">Reactivar</button>`;
	return `<button class="button button-quiet button-danger" type="button" data-action="delete-user" data-user-id="${escapeHtml(user.id || '')}" data-user-name="${escapeHtml(user.name)}">Suspender</button>`;
}
function roleSelect(user) {
	if (!canManageUsers() || (state.user?.id && user.id === state.user.id) || !user.roleId) return `<span class="user-table-role">${escapeHtml(user.role)}</span>`;
	return `<select class="filter-select" aria-label="Rol de ${escapeHtml(user.name)}" data-user-role="${escapeHtml(user.id)}">${Object.entries(roleLabel).map(([id, label]) => `<option value="${id}"${user.roleId === id ? ' selected' : ''}>${label}</option>`).join('')}</select>`;
}
export function renderUsers() {
	const userStatus = (user) => {
		const key = user.statusId || (user.status === 'Invitado' ? 'invited' : user.status === 'Suspendido' ? 'suspended' : 'active');
		const label = key === 'invited' ? 'Invitado' : key === 'suspended' ? 'Suspendido' : 'Activo';
		const tone = key === 'invited' ? 'processing' : key === 'suspended' ? 'closed' : 'open';
		return `<span class="status-pill ${tone}">${label}</span>`;
	};
	content().innerHTML = `${heading('Administración','Usuarios y roles','Controla quién accede a los expedientes de tu organización.', canManageUsers() ? `<button class="button button-primary" data-action="invite-user">${icon('users')}<span>Invitar usuario</span></button>` : '')}<section class="panel list-panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>Usuario</th><th>Rol</th><th>Estado</th>${canManageUsers() ? '<th>Acciones</th>' : ''}</tr></thead><tbody>${users.map((user)=>`<tr><td><span class="owner-chip"><span class="owner-avatar">${user.initials}</span><span class="file-copy"><strong>${escapeHtml(user.name)}</strong><small>${escapeHtml(user.email)}</small></span></span></td><td>${roleSelect(user)}</td><td>${userStatus(user)}</td>${canManageUsers() ? `<td>${deleteUserButton(user)}</td>` : ''}</tr>`).join('')}</tbody></table></div></section>`;
}
export function renderAudit() {
	if (apiMode !== 'demo') {
		const actorOptions = users.map((user) => `<option value="${escapeHtml(user.id)}"${state.auditActor === user.id ? ' selected' : ''}>${escapeHtml(user.name)}</option>`).join('');
		const resources = [['', 'Todos los recursos'], ['user', 'Usuarios'], ['case', 'Expedientes'], ['document', 'Documentos'], ['category', 'Categorías'], ['conversation', 'Consultas'], ['notification', 'Notificaciones']];
		const rowsHtml = state.activity.length ? state.activity.map((event) => {
			const actor = users.find((user) => user.id === event.actorId)?.name || 'Usuario';
			const open = event.resourceType === 'case' && event.resourceId ? `<button class="button button-quiet" type="button" data-open-case="${escapeHtml(event.resourceId)}">Abrir</button>` : '';
			return `<div class="activity-item"><span class="activity-marker">${icon('activity')}</span><div class="activity-copy"><p><strong>${escapeHtml(actor)}</strong> ${escapeHtml(event.action)}</p><small>${escapeHtml(event.resourceType || 'recurso')} · ${escapeHtml(formatWhen(event.occurredAt))}</small></div>${open}</div>`;
		}).join('') : '<div class="empty-state">No hay eventos con esos filtros.</div>';
		content().innerHTML = `${heading('Trazabilidad','Registro de auditoría','Historial de operaciones registradas en tu organización.')}<form class="list-toolbar" data-audit-filters><select name="actorId" aria-label="Filtrar por persona"><option value="">Todas las personas</option>${actorOptions}</select><select name="resourceType" aria-label="Filtrar por recurso">${resources.map(([value, label]) => `<option value="${value}"${state.auditResource === value ? ' selected' : ''}>${label}</option>`).join('')}</select><input name="from" type="date" aria-label="Desde" value="${escapeHtml(state.auditFrom || '')}"><input name="to" type="date" aria-label="Hasta" value="${escapeHtml(state.auditTo || '')}"><button class="button button-primary" type="submit">Filtrar</button></form><section class="panel"><div class="activity-list">${rowsHtml}</div>${listPager('audit')}</section>`;
		return;
	}
	content().innerHTML = `${heading('Trazabilidad','Registro de auditoría','Historial de operaciones y consultas realizadas en la plataforma.')}<section class="panel"><div class="panel-heading"><div><h2>Actividad reciente</h2><p>Los eventos de auditoría son inmutables.</p></div></div><div class="activity-list"><div class="activity-item"><span class="activity-marker">${icon('upload')}</span><div class="activity-copy"><p><strong>Mariana García</strong> cargó Resolución 118/2024 — Requisitos de contratación</p><small>document.uploaded · EXP-2024-018 · 16 oct 2026, 10:42</small></div></div><div class="activity-item"><span class="activity-marker">${icon('sparkles')}</span><div class="activity-copy"><p><strong>Lucía Torres</strong> consultó: “¿Qué requisitos establece la resolución para contratar?”</p><small>assistant.query · 3 fuentes consultadas · 16 oct 2026, 10:06</small></div></div><div class="activity-item"><span class="activity-marker">${icon('check')}</span><div class="activity-copy"><p><strong>Diego Navarro</strong> cambió el estado de un expediente a En revisión</p><small>case.status_changed · EXP-2024-011 · 16 oct 2026, 09:18</small></div></div></div></section>`;
}
function caseIsActive(status) {
	return !['closed', 'archived'].includes(status);
}
function matterTally() {
	const rows = state.metrics?.cases?.matters;
	const subRows = state.metrics?.cases?.subMatters;
	if (Array.isArray(rows)) {
		return {
			total: state.metrics.cases.total ?? 0,
			active: state.metrics.cases.active ?? 0,
			byMatter: Object.fromEntries(rows.map((row) => [row.matter || 'none', { total: row.total || 0, active: row.active || 0 }])),
			bySubMatter: Array.isArray(subRows)
				? Object.fromEntries(subRows.map((row) => [row.subMatter, { total: row.total || 0, active: row.active || 0 }]))
				: {},
		};
	}
	const byMatter = {};
	const bySubMatter = {};
	cases.forEach((item) => {
		const key = item.matter || 'none';
		const current = byMatter[key] || { total: 0, active: 0 };
		current.total += 1;
		if (caseIsActive(item.status)) current.active += 1;
		byMatter[key] = current;
		if (item.subMatter) {
			const subCurrent = bySubMatter[item.subMatter] || { total: 0, active: 0 };
			subCurrent.total += 1;
			if (caseIsActive(item.status)) subCurrent.active += 1;
			bySubMatter[item.subMatter] = subCurrent;
		}
	});
	return { total: cases.length, active: cases.filter((item) => caseIsActive(item.status)).length, byMatter, bySubMatter };
}
export function renderCategories() {
	const summary = matterTally();
	const countOf = (id) => summary.byMatter[id] || { total: 0, active: 0 };
	const subCountOf = (id) => summary.bySubMatter[id] || { total: 0, active: 0 };
	const associated = (total) => total === 1 ? '1 expediente' : `${total} expedientes`;
	const usedMatters = caseMatters.filter((matter) => countOf(matter.id).total > 0).length;
	const rowsHtml = caseMatters.map((matter) => {
		const count = countOf(matter.id);
		const empty = count.total === 0;
		const materiaButtons = matter.submatters.map((sub) => {
			const sc = subCountOf(sub.id);
			return `<button type="button" class="category-materia-chip${sc.total > 0 ? ' has-cases' : ''}" data-submatter-jump="${escapeHtml(sub.id)}" data-matter-parent="${escapeHtml(matter.id)}" title="${escapeHtml(sub.description)}">${escapeHtml(sub.name)}${sc.total > 0 ? ` <span>${sc.total}</span>` : ''}</button>`;
		}).join('');
		return `<tr class="category-subrow"><td class="category-subname"><button type="button" class="link-button category-branch-link" data-matter-jump="${escapeHtml(matter.id)}">${escapeHtml(matter.name)}</button></td><td class="category-subdesc"><p class="category-desc-text">${escapeHtml(matter.description)}</p><div class="category-materia-chips">${materiaButtons}</div></td><td class="category-subcount"><button type="button" class="category-count-btn" data-matter-jump="${escapeHtml(matter.id)}"><span class="category-count-chip${empty ? ' is-empty' : ''}"><strong>${count.active}</strong> <small>${count.active === 1 ? 'activo' : 'activos'} · ${associated(count.total)}</small></span></button></td></tr>`;
	}).join('');
	content().innerHTML = `${heading('Organización','Categorías y subcategorías','Ramas del derecho y materias habituales del estudio. Haz clic en una rama o en una materia para filtrar tus expedientes.')}<section class="kpi-grid is-three"><div class="kpi"><div class="kpi-label">Total de expedientes<span class="kpi-icon">${icon('folder')}</span></div><div class="kpi-value">${summary.total}</div><div class="kpi-caption">en la organización</div></div><div class="kpi"><div class="kpi-label">Expedientes activos<span class="kpi-icon">${icon('check')}</span></div><div class="kpi-value">${summary.active}</div><div class="kpi-caption">${summary.total - summary.active} cerrados o archivados</div></div><div class="kpi"><div class="kpi-label">Categorías en uso<span class="kpi-icon amber">${icon('folder')}</span></div><div class="kpi-value">${usedMatters}</div><div class="kpi-caption">de ${caseMatters.length} ramas del derecho</div></div></section><section class="panel category-group-panel"><div class="panel-heading"><div><h2>Ramas del Derecho y materias habituales</h2><p>Selecciona cualquier rama o subcategoría para ver sus expedientes.</p></div><span class="category-summary-badge">${usedMatters === 1 ? '1 rama con expedientes' : `${usedMatters} ramas con expedientes`}</span></div><div class="table-wrap"><table class="data-table category-subtable"><thead><tr><th>Categoría (Rama del Derecho)</th><th>Subcategorías / Materias habituales</th><th>Expedientes</th></tr></thead><tbody>${rowsHtml}</tbody></table></div></section>`;
}
export function renderOcr() {
	const queue = documents.filter((doc) => ['processing', 'uploaded', 'stored', 'review', 'failed'].includes(doc.status));
	const indexed = documents.filter((doc) => doc.status === 'indexed');
	const queueNote = (doc) => doc.status === 'failed' ? 'La extracción no terminó. Puedes reintentarla.' : doc.status === 'processing' ? 'Extracción en curso.' : doc.status === 'stored' ? 'Guardado, todavía sin extracción de texto.' : 'Pendiente de extracción.';
	const queueRows = queue.length ? queue.map((doc) => `<tr><td><strong>${escapeHtml(doc.title)}</strong><br><small>${queueNote(doc)}</small></td><td>${pill(doc.status)}</td><td>${can('documents.process') ? `<button class="button button-quiet" type="button" data-document-action="ocr" data-document-id="${escapeHtml(doc.id)}">${doc.status === 'failed' ? 'Reintentar' : 'Procesar'}</button>` : ''}</td></tr>`).join('') : '<tr><td colspan="3"><div class="empty-state">No hay documentos pendientes ni con error de extracción.</div></td></tr>';
	const indexedRows = indexed.length ? indexed.map((doc) => `<tr><td><strong>${escapeHtml(doc.title)}</strong><br><small>${escapeHtml(doc.caseName || '')}</small></td><td>${pill(doc.status)}</td><td><button class="button button-quiet" type="button" data-document-action="text" data-document-id="${escapeHtml(doc.id)}">Ver texto</button></td></tr>`).join('') : '<tr><td colspan="3"><div class="empty-state">Todavía no hay documentos con texto extraído.</div></td></tr>';
	content().innerHTML = `${heading('Procesamiento','OCR e indexación','Al subir un PDF con texto, el sistema lo extrae, lo guarda y lo deja listo para búsqueda y el asistente.')}<section class="panel list-panel"><div class="panel-heading"><div><h2>Pendientes</h2><p>Documentos que aún no tienen texto extraído.</p></div></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Documento</th><th>Estado</th><th></th></tr></thead><tbody>${queueRows}</tbody></table></div></section><section class="panel list-panel"><div class="panel-heading"><div><h2>Texto extraído</h2><p>Documentos listos para consultar.</p></div></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Documento</th><th>Estado</th><th></th></tr></thead><tbody>${indexedRows}</tbody></table></div></section>`;
}
export function renderNotifications() {
	const unread = state.notifications.some((item) => !item.readAt) || state.paging?.notifications?.total > 0 && state.notificationUnread;
	const jump = (item) => item.resourceType === 'case' && item.resourceId ? `<button class="button button-quiet" type="button" data-open-case="${escapeHtml(item.resourceId)}">Abrir expediente</button>` : item.resourceType === 'document' && item.resourceId ? `<button class="button button-quiet" type="button" data-search-open="${escapeHtml(item.resourceId)}">Abrir documento</button>` : '';
	const items = state.notifications.length ? state.notifications.map((item) => `<div class="activity-item${item.readAt ? ' is-read' : ''}"><span class="activity-marker">${icon('scan')}</span><div class="activity-copy"><p><strong>${escapeHtml(item.title)}</strong></p><small>${escapeHtml(item.body || '')} · ${escapeHtml(formatWhen(item.createdAt))}</small></div><span class="version-actions">${jump(item)}${item.readAt ? '<span class="status-pill open">Leída</span>' : `<button class="button button-quiet" type="button" data-notification-read="${escapeHtml(item.id)}">Marcar leída</button>`}</span></div>`).join('') : '<div class="empty-state">No hay notificaciones.</div>';
	const actions = `<button class="button ${state.notificationUnread ? 'button-primary' : 'button-quiet'}" type="button" data-notifications-unread="${state.notificationUnread ? '0' : '1'}">${state.notificationUnread ? 'Ver todas' : 'Solo no leídas'}</button>${unread ? '<button class="button button-quiet" type="button" data-notifications-read-all>Marcar todas</button>' : ''}`;
	content().innerHTML = `${heading('Actividad','Notificaciones','Avisos de tu usuario. Puedes abrir el expediente o el documento cuando el aviso lo indica.', actions)}<section class="panel"><div class="activity-list">${items}</div>${listPager('notifications')}</section>`;
}
const tenantIcons = [
	{ id: 'building', name: 'Institución' },
	{ id: 'balance', name: 'Justicia' },
	{ id: 'shield', name: 'Custodia' },
	{ id: 'landmark', name: 'Sede' },
	{ id: 'book', name: 'Biblioteca' },
	{ id: 'folder', name: 'Archivo' },
	{ id: 'users', name: 'Equipo' },
	{ id: 'seal', name: 'Sello' },
];

const appearancePalettes = [
	{ id: 'workspace', name: 'Workspace', blurb: 'Claro y limpio estilo Google.', swatches: ['#0b57d0', '#d3e3fd', '#f8fafd'] },
	{ id: 'onix', name: 'Ónix', blurb: 'Minimalista en gris grafito.', swatches: ['#18181b', '#e4e4e7', '#f8f8f9'] },
	{ id: 'atlantico', name: 'Atlántico', blurb: 'Barra lateral navy corporativo.', swatches: ['#152642', '#d4e4fb', '#f4f7fb'] },
	{ id: 'bosque', name: 'Bosque', blurb: 'Barra lateral verde jurídico.', swatches: ['#182b24', '#d8eadf', '#f6f7f4'] },
	{ id: 'borgona', name: 'Borgoña', blurb: 'Barra lateral vino notarial.', swatches: ['#3b1320', '#f4dce3', '#faf6f7'] },
];

const accountStatusLabel = { active: 'Activo', invited: 'Invitado', suspended: 'Suspendido' };
function settingsTabs(section, allowAppearance) {
	const tab = (id, label) => `<button class="button ${section === id ? 'button-primary' : 'button-quiet'}" type="button" role="tab" aria-selected="${section === id ? 'true' : 'false'}" data-settings-section="${id}">${label}</button>`;
	return `<div class="settings-tabs" role="tablist" aria-label="Secciones de la cuenta">${tab('profile', 'Perfil')}${tab('password', 'Contraseña')}${allowAppearance ? tab('appearance', 'Apariencia') : ''}</div>`;
}
function profileSettingsHtml(user) {
	const roleName = roleLabel[user.role] || 'Sin rol';
	const roleDetail = roleDescription[user.role] || roleName;
	const status = accountStatusLabel[user.status] || 'Activo';
	const statusClass = user.status === 'suspended' ? ' is-suspended' : user.status === 'invited' ? ' is-invited' : '';
	const space = state.organization?.name || 'Tu institución';
	return `<section class="panel settings-card" aria-labelledby="settings-account-title"><header class="settings-account"><span class="settings-avatar" aria-hidden="true">${escapeHtml(initials(user.name || 'Usuario') || 'LC')}</span><div><h2 id="settings-account-title">${escapeHtml(user.name || 'Usuario en sesión')}</h2><p>${escapeHtml(roleDetail)}</p><span class="settings-status${statusClass}">${escapeHtml(status)}</span></div></header><dl class="settings-facts" aria-label="Datos de solo lectura"><div><dt>Rol</dt><dd>${escapeHtml(roleName)}</dd></div><div><dt>Estado</dt><dd>${escapeHtml(status)}</dd></div><div><dt>Espacio</dt><dd>${escapeHtml(space)}</dd></div></dl></section><form class="panel settings-card" data-settings-profile><div class="settings-card-head"><h2>Datos editables</h2><p>Puedes cambiar tu nombre y tu correo. El rol y el estado los administra la institución.</p></div><div class="settings-fields"><label for="settings-profile-name">Nombre<input id="settings-profile-name" name="name" autocomplete="name" required minlength="2" maxlength="160" value="${escapeHtml(user.name || '')}"></label><label for="settings-profile-email">Correo<input id="settings-profile-email" name="email" type="email" autocomplete="email" required maxlength="255" value="${escapeHtml(user.email || '')}"></label></div><p class="settings-form-error" data-settings-error role="alert" hidden></p><div class="settings-actions"><button class="button button-quiet" type="button" data-settings-reset>Cancelar</button><button class="button button-primary" type="submit" data-settings-save="Guardando…">Guardar perfil</button></div></form><section class="panel settings-card settings-danger" aria-labelledby="settings-suspend-title"><div class="settings-card-head"><h2 id="settings-suspend-title">Suspender cuenta</h2><p>Perderás el acceso hasta que un administrador reactive la cuenta. Esta acción pide confirmación.</p></div><button class="button button-danger" type="button" data-delete-profile>Suspender mi cuenta</button></section>`;
}
function passwordSettingsHtml() {
	return `<form class="panel settings-card" data-settings-password><div class="settings-card-head"><h2>Cambiar contraseña</h2><p>Usa al menos 12 caracteres. La sesión actual se mantiene.</p></div><div class="settings-fields"><label for="settings-password-current">Contraseña actual<input id="settings-password-current" name="currentPassword" type="password" autocomplete="current-password" required></label><label for="settings-password-new">Nueva contraseña<input id="settings-password-new" name="password" type="password" autocomplete="new-password" minlength="12" required></label><label for="settings-password-confirm">Confirmar<input id="settings-password-confirm" name="password_confirmation" type="password" autocomplete="new-password" minlength="12" required></label></div><p class="settings-form-error" data-settings-error role="alert" hidden></p><div class="settings-actions"><button class="button button-primary" type="submit" data-settings-save="Actualizando…">Actualizar contraseña</button></div></form>`;
}
export function renderSettings() {
	const allowAppearance = canCustomizeAppearance();
	const requested = state.settingsSection || document.documentElement.dataset.initialSettingsSection || 'profile';
	const section = !allowAppearance && requested === 'appearance' ? 'profile' : requested;
	const user = state.user || {};
	const currentTheme = document.documentElement.dataset.theme || localStorage.getItem('legalcloud.appearance') || 'system';
	const currentPalette = document.documentElement.dataset.palette || localStorage.getItem('legalcloud.palette.v2') || 'workspace';
	const paletteCards = appearancePalettes.map((palette) => {
		const selected = palette.id === currentPalette ? ' is-selected' : '';
		const swatch = palette.swatches.map((color) => `<span style="background:${color}"></span>`).join('');
		return `<button class="theme-palette-card${selected}" type="button" data-palette-choice="${palette.id}" aria-pressed="${palette.id === currentPalette ? 'true' : 'false'}"><div class="theme-palette-swatch" aria-hidden="true">${swatch}</div><strong>${escapeHtml(palette.name)}</strong><small>${escapeHtml(palette.blurb)}</small></button>`;
	}).join('');
	const currentIcon = tenantIcons.some((item) => item.id === state.organization?.icon) ? state.organization.icon : 'building';
	const canEditIcon = can('users.manage');
	const iconCards = tenantIcons.map((item) => {
		const selected = item.id === currentIcon ? ' is-selected' : '';
		return `<button class="tenant-icon-card${selected}" type="button" data-tenant-icon="${item.id}" aria-pressed="${item.id === currentIcon ? 'true' : 'false'}"${canEditIcon ? '' : ' disabled'}><span class="tenant-icon-mark">${icon(item.id)}</span><strong>${escapeHtml(item.name)}</strong></button>`;
	}).join('');
	const identityPreview = `<div class="tenant-identity"><span class="tenant-identity-mark">${icon(currentIcon)}</span><div><strong>${escapeHtml(state.organization?.name || 'Tu institución')}</strong><small>${canEditIcon ? 'El ícono identifica este espacio para todo el equipo.' : 'Solo un administrador puede cambiar el ícono del espacio.'}</small></div></div>`;
	const appearancePanel = `<section class="panel form-grid"><div><h2>Identidad del espacio</h2><p>El ícono se guarda en la organización y aparece en la barra lateral.</p></div>${identityPreview}<div class="tenant-icon-grid">${iconCards}</div></section><section class="panel form-grid"><div><h2>Este navegador</h2><p>El modo y la paleta se guardan en este equipo. No cambian el espacio de los demás.</p></div><label class="list-search">Modo<select data-appearance><option value="system"${currentTheme === 'system' ? ' selected' : ''}>Sistema</option><option value="light"${currentTheme === 'light' ? ' selected' : ''}>Claro</option><option value="dark"${currentTheme === 'dark' ? ' selected' : ''}>Oscuro</option></select></label><div><h3 class="appearance-subtitle">Paleta de color</h3><p class="appearance-note">Elige una identidad visual para esta sesión.</p><div class="theme-palette-grid">${paletteCards}</div></div></section>`;
	const tabs = settingsTabs(section, allowAppearance);
	const pageHeading = heading('Cuenta','Configuración', allowAppearance ? 'Actualiza tu perfil, la contraseña o la apariencia de este navegador.' : 'Actualiza tu perfil o la contraseña.');
	const profileBody = `<div class="settings-page">${pageHeading}<div class="settings-layout">${tabs}${section === 'password' ? passwordSettingsHtml() : profileSettingsHtml(user)}</div></div>`;
	content().innerHTML = section === 'appearance' ? `<div class="settings-page">${pageHeading}${tabs}${appearancePanel}</div>` : profileBody;
}
export function render() {
	if (!allowedViews().includes(state.view)) state.view = 'dashboard';
	document.querySelector('[data-breadcrumb]').textContent = viewNames[state.view];
	document.querySelectorAll('[data-nav]').forEach((button) => button.classList.toggle('is-active', button.dataset.nav === state.view));
	({ dashboard, cases: renderCases, documents: renderDocuments, categories: renderCategories, ocr: renderOcr, search: renderSearch, assistant: renderAssistant, users: renderUsers, notifications: renderNotifications, settings: renderSettings, audit: renderAudit }[state.view] || dashboard)();
	drawIcons(content());
}
