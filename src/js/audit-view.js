import { icon } from './icons';
import { escapeHtml, renderChatMarkdown } from './format';
import { apiMode, canAudit, cases, content, isAdmin, state, users } from './store';

function formatAuditTimestamp(value) {
    const date = new Date(value || '');
    if (Number.isNaN(date.getTime())) return '—';
    const d = String(date.getDate()).padStart(2, '0');
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const y = date.getFullYear();
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    const ss = String(date.getSeconds()).padStart(2, '0');
    return `${d}/${m}/${y} ${hh}:${mm}:${ss}`;
}

function renderAuditObjectCell(event) {
    const typeLabel = event.tipoObjetoLabel || event.tipoObjeto || event.resourceType || 'Objeto';
    const name = event.objetoNombre || event.objetoId || '—';
    const isCase = event.tipoObjeto === 'expediente' && event.objetoId;
    const isDoc = event.tipoObjeto === 'documento' && event.objetoId;
    const caseIdInDetail = event.detalle?.expedienteId || event.detalle?.caseId || '';

    const titleMarkup = isCase
        ? `<button type="button" class="audit-object-link" data-open-case="${escapeHtml(event.objetoId)}">${escapeHtml(name)}</button>`
        : `<strong>${escapeHtml(name)}</strong>`;

    const subCase = !isCase && event.detalle?.expedienteReferencia
        ? ` · ${escapeHtml(event.detalle.expedienteReferencia)}`
        : (!isCase && caseIdInDetail ? ` · Exp.` : '');

    const docHint = isDoc && event.detalle?.fileName && event.detalle.fileName !== name
        ? ` · ${escapeHtml(event.detalle.fileName)}`
        : '';

    return `<div class="audit-object-cell">${titleMarkup}<small>${escapeHtml(typeLabel)}${subCase}${docHint}</small></div>`;
}

function renderAuditRows(events, allowJsonToggle = true) {
    if (!events || events.length === 0) {
        return '<tr><td colspan="5"><div class="empty-state">No se encontraron eventos de auditoría con los filtros seleccionados.</div></td></tr>';
    }
    return events.map((event) => {
        const idKey = String(event.id);
        const expanded = Boolean(state.auditExpandedIds?.[idKey]);
        const detailSummary = event.detalleResumen || '—';
        const hasJson = event.detalle && Object.keys(event.detalle).length > 0;
        const jsonToggle = allowJsonToggle && hasJson
            ? `<button type="button" class="audit-json-toggle" data-audit-toggle-json="${escapeHtml(idKey)}" aria-expanded="${expanded ? 'true' : 'false'}">${expanded ? 'Ocultar detalle' : 'Ver JSON'}</button>`
            : '';
        const jsonBlock = allowJsonToggle && hasJson && expanded
            ? `<pre class="audit-json-pre">${escapeHtml(JSON.stringify(event.detalle, null, 2))}</pre>`
            : '';

        const roleText = event.rolLabel || event.rol || '';
        const ipNote = event.ip ? ` · IP ${escapeHtml(event.ip)}` : '';

        return `<tr>
            <td class="audit-col-time">
                <span class="audit-mono">${escapeHtml(formatAuditTimestamp(event.fechaHora || event.occurredAt))}</span>
                <small class="audit-mono-sub">#${escapeHtml(idKey)}</small>
            </td>
            <td class="audit-col-user">
                <strong>${escapeHtml(event.usuarioNombre || 'Sistema')}</strong>
                <small>${escapeHtml(roleText)}${ipNote}</small>
            </td>
            <td class="audit-col-action">
                <span class="audit-action-label">${escapeHtml(event.accionLabel || event.accion || event.action)}</span>
                <small class="audit-mono-sub">${escapeHtml(event.accion || event.action || '')}</small>
            </td>
            <td class="audit-col-object">${renderAuditObjectCell(event)}</td>
            <td class="audit-col-detail">
                <div class="audit-detail-row">
                    <span>${escapeHtml(detailSummary)}</span>
                    ${jsonToggle}
                </div>
                ${jsonBlock}
            </td>
        </tr>`;
    }).join('');
}

function renderPeriodicSummaryBanner() {
    const summary = state.auditPeriodicResult;
    if (!summary) return '';
    const periodLabel = summary.periodo === 'weekly' ? 'Resumen semanal (últimos 7 días)' : 'Resumen diario (últimas 24 horas)';
    const topUsers = Array.isArray(summary.usuariosMasActivos) && summary.usuariosMasActivos.length
        ? summary.usuariosMasActivos.map((u) => `${escapeHtml(u.usuarioNombre)} (${u.total})`).join(', ')
        : 'Sin actividad registrada';

    const anomaliesHtml = Array.isArray(summary.eventosInusuales) && summary.eventosInusuales.length
        ? `<div class="audit-anomalies">
            <strong>Eventos inusuales detectados (${summary.eventosInusuales.length}):</strong>
            <ul>${summary.eventosInusuales.map((a) => `<li><strong>[${escapeHtml(a.severidad.toUpperCase())}]</strong> ${escapeHtml(a.descripcion)}</li>`).join('')}</ul>
           </div>`
        : '<p class="audit-summary-clean">No se detectaron eventos inusuales en este periodo.</p>';

    return `<section class="panel audit-periodic-card" aria-label="Resumen periódico de actividad">
        <div class="audit-periodic-head">
            <div>
                <p class="eyebrow">Notificación enviada a administradores</p>
                <h2>${escapeHtml(periodLabel)}</h2>
            </div>
            <button type="button" class="button button-quiet" data-audit-dismiss-periodic>Cerrar</button>
        </div>
        <dl class="audit-metric-strip">
            <div><dt>Total acciones</dt><dd class="audit-mono">${summary.totalAcciones}</dd></div>
            <div><dt>Docs subidos / versiones</dt><dd class="audit-mono">${summary.documentosSubidos}</dd></div>
            <div><dt>Eliminados / archivados</dt><dd class="audit-mono">${summary.documentosEliminados}</dd></div>
            <div><dt>Descargas</dt><dd class="audit-mono">${summary.documentosDescargados}</dd></div>
            <div><dt>Consultas IA</dt><dd class="audit-mono">${summary.consultasIa}</dd></div>
            <div><dt>Accesos fallidos</dt><dd class="audit-mono">${summary.accesosFallidos}</dd></div>
        </dl>
        <p class="audit-top-users"><strong>Usuarios más activos:</strong> ${topUsers}</p>
        ${anomaliesHtml}
    </section>`;
}

function renderAuditAiSection(caseOptions) {
    const firstCaseRef = caseOptions[0]?.reference || 'EXP-2026-014';
    const suggestions = [
        `¿Qué pasó hoy en el expediente ${firstCaseRef}?`,
        '¿Quién eliminó documentos esta semana?',
        'Hazme un resumen de la actividad de hoy',
        '¿Qué consultas se hicieron al asistente IA esta semana?',
    ];

    const scopeNote = !isAdmin()
        ? 'Tu rol (Responsable documental) consulta expedientes, documentos y consultas IA.'
        : 'Analiza únicamente eventos reales del registro audit_log de este espacio.';

    let resultHtml = '';
    if (state.auditAiLoading) {
        resultHtml = `<div class="audit-ai-status" role="status" aria-live="polite">
            <span class="audit-ai-spinner" aria-hidden="true"></span>
            <span>Consultando la bitácora de auditoría y redactando resumen fundamentado…</span>
        </div>`;
    } else if (state.auditAiError) {
        resultHtml = `<div class="audit-ai-error" role="alert">${escapeHtml(state.auditAiError)}</div>`;
    } else if (state.auditAiResult) {
        const res = state.auditAiResult;
        const applied = res.filtersApplied || {};
        const filterBits = [
            applied.rangoFechas ? `Fecha: ${applied.rangoFechas}` : '',
            applied.usuario ? `Usuario: ${applied.usuario}` : '',
            applied.expediente ? `Expediente: ${applied.expediente}` : '',
            `Eventos analizados: ${res.totalMatched ?? (res.sourceEvents?.length || 0)}`,
        ].filter(Boolean);

        const evidenceRows = Array.isArray(res.sourceEvents) && res.sourceEvents.length
            ? `<div class="audit-evidence-block">
                <div class="audit-evidence-head">
                    <h3>Eventos de origen verificables (${res.sourceEvents.length})</h3>
                    <span>Cada afirmación del resumen se respalda en estos registros exactos de audit_log.</span>
                </div>
                <div class="table-wrap">
                    <table class="data-table audit-table audit-evidence-table">
                        <thead>
                            <tr>
                                <th>Fecha y hora</th>
                                <th>Usuario</th>
                                <th>Acción</th>
                                <th>Objeto afectado</th>
                                <th>Detalle</th>
                            </tr>
                        </thead>
                        <tbody>${renderAuditRows(res.sourceEvents, false)}</tbody>
                    </table>
                </div>
            </div>`
            : '';

        resultHtml = `<div class="audit-ai-result">
            <div class="audit-ai-meta">${escapeHtml(filterBits.join(' · '))}</div>
            <div class="audit-ai-answer">${renderChatMarkdown(res.answer || '')}</div>
            ${evidenceRows}
        </div>`;
    }

    return `<section class="panel audit-ai-panel" aria-labelledby="audit-ai-title">
        <div class="audit-ai-header">
            <div>
                <h2 id="audit-ai-title">${icon('sparkles')}<span>Resúmenes de auditoría con IA</span></h2>
                <p>${escapeHtml(scopeNote)}</p>
            </div>
        </div>
        <form class="audit-ai-form" data-audit-ai-form>
            <input
                type="text"
                name="question"
                class="audit-ai-input"
                placeholder="Ej. ¿Qué pasó hoy en el expediente ${escapeHtml(firstCaseRef)}? o ¿Quién eliminó documentos esta semana?"
                value="${escapeHtml(state.auditAiQuestion || '')}"
                maxlength="600"
                required
                ${state.auditAiLoading ? 'disabled' : ''}
            >
            <button type="submit" class="button button-primary" ${state.auditAiLoading ? 'disabled' : ''}>
                ${icon('send')}<span>${state.auditAiLoading ? 'Analizando…' : 'Preguntar'}</span>
            </button>
        </form>
        <div class="audit-ai-prompts" aria-label="Preguntas sugeridas">
            ${suggestions.map((q) => `<button type="button" class="audit-prompt-btn" data-audit-ai-prompt="${escapeHtml(q)}" ${state.auditAiLoading ? 'disabled' : ''}>${escapeHtml(q)}</button>`).join('')}
        </div>
        ${resultHtml}
    </section>`;
}

export function renderAuditScreen({ heading, listPager }) {
    if (!canAudit()) {
        content().innerHTML = `${heading('Trazabilidad', 'Acceso restringido', 'La pantalla de Auditoría está disponible solo para administradores y responsables documentales.')}
        <section class="panel"><div class="empty-state">Tu rol actual no tiene permisos para consultar el registro de auditoría.</div></section>`;
        return;
    }

    const filterMeta = state.auditFiltersMeta || { users: [], cases: [], actions: [] };
    const userOptions = filterMeta.users?.length ? filterMeta.users : users;
    const caseOptions = filterMeta.cases?.length ? filterMeta.cases : cases;
    const actionOptions = filterMeta.actions?.length ? filterMeta.actions : [];

    const headerActions = `
        <button class="button button-quiet" type="button" data-audit-export="xlsx">${icon('download')}<span>Exportar Excel</span></button>
        <button class="button button-quiet" type="button" data-audit-export="pdf">${icon('file')}<span>Exportar PDF</span></button>
        ${isAdmin() ? `
            <button class="button button-quiet" type="button" data-audit-periodic="daily" ${state.auditPeriodicBusy ? 'disabled' : ''}>${icon('bell')}<span>Resumen diario</span></button>
            <button class="button button-primary" type="button" data-audit-periodic="weekly" ${state.auditPeriodicBusy ? 'disabled' : ''}>${icon('calendar')}<span>Resumen semanal</span></button>
        ` : ''}
    `;

    const subtitle = isAdmin()
        ? 'Bitácora inmutable de solo lectura aislada por espacio de trabajo. Ningún usuario puede editar ni eliminar registros.'
        : 'Bitácora inmutable de solo lectura para expedientes, documentos y consultas al asistente IA.';

    const hasActiveFilters = Boolean(
        state.auditActor || state.auditAction || state.auditCaseId || state.auditFrom || state.auditTo,
    );

    const rowsSource = apiMode === 'demo'
        ? [
            {
                id: 103,
                fechaHora: new Date().toISOString(),
                usuarioNombre: 'Mariana García',
                rolLabel: 'Administrador',
                accion: 'documento.creado',
                accionLabel: 'Documento subido',
                tipoObjeto: 'documento',
                tipoObjetoLabel: 'Documento',
                objetoId: 'doc-1',
                objetoNombre: 'Resolución 118/2024 — Requisitos de contratación',
                detalleResumen: 'Archivo: resolucion-118-2024.pdf · Exp: EXP-2024-018',
                detalle: { fileName: 'resolucion-118-2024.pdf', expedienteReferencia: 'EXP-2024-018' },
                ip: '127.0.0.1',
            },
            {
                id: 102,
                fechaHora: new Date(Date.now() - 3600 * 1000).toISOString(),
                usuarioNombre: 'Lucía Torres',
                rolLabel: 'Analista',
                accion: 'consulta_ia.realizada',
                accionLabel: 'Consulta al asistente IA',
                tipoObjeto: 'consulta_ia',
                tipoObjetoLabel: 'Consulta IA',
                objetoId: 'conv-1',
                objetoNombre: 'Requisitos de contratación',
                detalleResumen: '“¿Qué requisitos establece la resolución?” (3 fuentes)',
                detalle: { pregunta: '¿Qué requisitos establece la resolución?', totalFuentes: 3 },
                ip: '127.0.0.1',
            },
        ]
        : state.activity;

    const totalCount = state.paging?.audit?.total ?? rowsSource.length;

    content().innerHTML = `
        <div class="audit-page">
            ${heading('Trazabilidad · Solo lectura', 'Auditoría', subtitle, headerActions)}
            ${renderPeriodicSummaryBanner()}
            ${renderAuditAiSection(caseOptions)}
            <section class="panel audit-table-panel" aria-labelledby="audit-log-heading">
                <div class="audit-panel-top">
                    <div>
                        <h2 id="audit-log-heading">Registro de actividad</h2>
                        <p>${totalCount} ${totalCount === 1 ? 'evento registrado' : 'eventos registrados'} · Orden cronológico inverso</p>
                    </div>
                </div>
                <form class="audit-filter-bar" data-audit-filters>
                    <label class="audit-filter-field">
                        <span>Usuario</span>
                        <select name="usuarioId" aria-label="Filtrar por usuario">
                            <option value="">Todos los usuarios</option>
                            ${userOptions.map((u) => `<option value="${escapeHtml(u.id)}"${state.auditActor === u.id ? ' selected' : ''}>${escapeHtml(u.name)}</option>`).join('')}
                        </select>
                    </label>
                    <label class="audit-filter-field">
                        <span>Tipo de acción</span>
                        <select name="accion" aria-label="Filtrar por tipo de acción">
                            <option value="">Todas las acciones</option>
                            ${actionOptions.map((a) => `<option value="${escapeHtml(a.value)}"${state.auditAction === a.value ? ' selected' : ''}>${escapeHtml(a.label)}</option>`).join('')}
                        </select>
                    </label>
                    <label class="audit-filter-field">
                        <span>Expediente</span>
                        <select name="expedienteId" aria-label="Filtrar por expediente">
                            <option value="">Todos los expedientes</option>
                            ${caseOptions.map((c) => `<option value="${escapeHtml(c.id)}"${state.auditCaseId === c.id ? ' selected' : ''}>${escapeHtml(`${c.reference} · ${c.title}`)}</option>`).join('')}
                        </select>
                    </label>
                    <label class="audit-filter-field">
                        <span>Desde</span>
                        <input name="from" type="date" aria-label="Fecha desde" value="${escapeHtml(state.auditFrom || '')}">
                    </label>
                    <label class="audit-filter-field">
                        <span>Hasta</span>
                        <input name="to" type="date" aria-label="Fecha hasta" value="${escapeHtml(state.auditTo || '')}">
                    </label>
                    <div class="audit-filter-actions">
                        <button class="button button-primary" type="submit">Filtrar</button>
                        ${hasActiveFilters ? '<button class="button button-quiet" type="button" data-audit-reset>Limpiar</button>' : ''}
                    </div>
                </form>
                <div class="table-wrap">
                    <table class="data-table audit-table">
                        <thead>
                            <tr>
                                <th>Fecha y hora</th>
                                <th>Usuario</th>
                                <th>Acción</th>
                                <th>Objeto afectado</th>
                                <th>Detalle</th>
                            </tr>
                        </thead>
                        <tbody>${renderAuditRows(rowsSource, true)}</tbody>
                    </table>
                </div>
                ${listPager('audit')}
            </section>
        </div>
    `;
}
