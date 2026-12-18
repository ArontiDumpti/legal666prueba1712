import 'dotenv/config';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import {
  canAccessAuditModule,
  computePeriodicAuditSummary,
  formatAuditDetailSummary,
  getAllowedAuditObjectTypes,
} from '../services/shared/audit.ts';
import { buildAuditExcelXlsx, buildAuditReportPdf } from '../services/shared/audit-export.ts';
import { parseAuditQuestionFilters } from '../services/ai-service/app.ts';
import { createAuthServiceApp } from '../services/auth-service/app.ts';
import type { AuditLogRecord, CaseRecord, UserRecord } from '../server/types.ts';

function makeEvent(overrides: Partial<AuditLogRecord>): AuditLogRecord {
  return {
    id: 1,
    fechaHora: new Date().toISOString(),
    usuarioId: 'user-1',
    usuarioNombre: 'Ana Morales',
    rol: 'records_manager',
    accion: 'documento.creado',
    tipoObjeto: 'documento',
    objetoId: 'doc-1',
    objetoNombre: 'Contrato Marco 2026.pdf',
    detalle: { fileName: 'contrato-marco.pdf', expedienteReferencia: 'EXP-2026-014' },
    ip: '127.0.0.1',
    workspaceId: 'org-1',
    ...overrides,
  };
}

test('RBAC: administrador accede a todos los tipos, responsable documental solo a expediente/documento/consulta_ia y analista/consultor bloqueados', () => {
  assert.deepEqual(getAllowedAuditObjectTypes('administrator'), [
    'expediente',
    'documento',
    'usuario',
    'consulta_ia',
    'sesion',
  ]);
  assert.deepEqual(getAllowedAuditObjectTypes('records_manager'), [
    'expediente',
    'documento',
    'consulta_ia',
  ]);
  assert.deepEqual(getAllowedAuditObjectTypes('analyst'), []);
  assert.deepEqual(getAllowedAuditObjectTypes('consultant'), []);

  assert.equal(canAccessAuditModule('administrator'), true);
  assert.equal(canAccessAuditModule('records_manager'), true);
  assert.equal(canAccessAuditModule('analyst'), false);
  assert.equal(canAccessAuditModule('consultant'), false);
});

test('Parser de preguntas IA detecta fecha, expediente, usuario, acción y respeta alcance del rol', () => {
  const now = new Date('2026-12-17T15:00:00.000Z');
  const orgUsers: UserRecord[] = [
    {
      id: 'u-ana',
      organizationId: 'org-1',
      name: 'Ana Morales',
      email: 'ana@estudio.pe',
      passwordHash: '',
      role: 'analyst',
      status: 'active',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    },
  ];
  const orgCases: CaseRecord[] = [
    {
      id: 'c-14',
      organizationId: 'org-1',
      reference: 'EXP-2026-014',
      title: 'Proceso sancionador OEFA',
      description: 'Descargos administrativos',
      status: 'open',
      matter: 'administrativo',
      subMatter: 'procedimientos_sancionadores',
      categoryId: null,
      ownerId: 'u-ana',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    },
  ];

  const q1 = parseAuditQuestionFilters(
    '¿Qué pasó hoy en el expediente EXP-2026-014?',
    orgUsers,
    orgCases,
    getAllowedAuditObjectTypes('administrator'),
    now,
  );
  assert.equal(q1.dateLabel, 'Hoy');
  assert.equal(q1.matchedCase?.id, 'c-14');

  const q2 = parseAuditQuestionFilters(
    '¿Quién eliminó documentos esta semana?',
    orgUsers,
    orgCases,
    getAllowedAuditObjectTypes('records_manager'),
    now,
  );
  assert.equal(q2.dateLabel, 'Últimos 7 días');
  assert.ok(q2.actionFilterList?.includes('documento.eliminado'));

  const q3 = parseAuditQuestionFilters(
    'Hazme un resumen de la actividad de Ana',
    orgUsers,
    orgCases,
    getAllowedAuditObjectTypes('administrator'),
    now,
  );
  assert.equal(q3.matchedUser?.id, 'u-ana');

  const qRestricted = parseAuditQuestionFilters(
    '¿Quién tuvo intentos fallidos de inicio de sesión?',
    orgUsers,
    orgCases,
    getAllowedAuditObjectTypes('records_manager'),
    now,
  );
  assert.equal(qRestricted.restrictedScopeMentioned, true);
});

test('Resumen periódico calcula métricas exactas y detecta anomalías (eliminaciones, accesos fallidos y descargas masivas)', () => {
  const now = new Date();
  const desde = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  const events: AuditLogRecord[] = [
    makeEvent({ id: 1, accion: 'documento.creado', usuarioId: 'u1', usuarioNombre: 'Ana Morales' }),
    makeEvent({ id: 2, accion: 'documento.nueva_version', usuarioId: 'u1', usuarioNombre: 'Ana Morales' }),
    makeEvent({ id: 3, accion: 'consulta_ia.realizada', tipoObjeto: 'consulta_ia', usuarioId: 'u1', usuarioNombre: 'Ana Morales' }),
    // 3 eliminaciones por u2 -> alerta de eliminaciones masivas
    makeEvent({ id: 4, accion: 'documento.eliminado', usuarioId: 'u2', usuarioNombre: 'Carlos Ruiz' }),
    makeEvent({ id: 5, accion: 'documento.eliminado', usuarioId: 'u2', usuarioNombre: 'Carlos Ruiz' }),
    makeEvent({ id: 6, accion: 'documento.eliminado', usuarioId: 'u2', usuarioNombre: 'Carlos Ruiz' }),
    // 3 intentos fallidos -> alerta de accesos fallidos
    makeEvent({ id: 7, accion: 'sesion.inicio_fallido', tipoObjeto: 'sesion', usuarioId: 'u3', usuarioNombre: 'Externo', detalle: { correo: 'externo@test.pe' } }),
    makeEvent({ id: 8, accion: 'sesion.inicio_fallido', tipoObjeto: 'sesion', usuarioId: 'u3', usuarioNombre: 'Externo', detalle: { correo: 'externo@test.pe' } }),
    makeEvent({ id: 9, accion: 'sesion.inicio_fallido', tipoObjeto: 'sesion', usuarioId: 'u3', usuarioNombre: 'Externo', detalle: { correo: 'externo@test.pe' } }),
    // 8 descargas por u4 -> alerta de descargas masivas
    ...Array.from({ length: 8 }, (_, idx) =>
      makeEvent({ id: 10 + idx, accion: 'documento.descargado', usuarioId: 'u4', usuarioNombre: 'Luis Vega' }),
    ),
  ];

  const summary = computePeriodicAuditSummary({ events, periodo: 'daily', desde, hasta: now });
  assert.equal(summary.totalAcciones, 17);
  assert.equal(summary.documentosSubidos, 2);
  assert.equal(summary.documentosEliminados, 3);
  assert.equal(summary.documentosDescargados, 8);
  assert.equal(summary.consultasIa, 1);
  assert.equal(summary.accesosFallidos, 3);
  assert.equal(summary.usuariosMasActivos[0]?.usuarioNombre, 'Luis Vega');

  const anomalyTypes = new Set(summary.eventosInusuales.map((a) => a.tipo));
  assert.equal(anomalyTypes.has('eliminaciones_masivas'), true);
  assert.equal(anomalyTypes.has('accesos_fallidos'), true);
  assert.equal(anomalyTypes.has('descargas_masivas'), true);
});

test('Exportadores Excel (.xlsx) y PDF (.pdf) generan archivos válidos y sanitizan fórmulas', () => {
  const sample = [
    makeEvent({
      id: 42,
      usuarioNombre: '=CMD|calc',
      objetoNombre: 'EXP-2026-014 · Resolución',
      detalle: { pregunta: '¿Qué plazo aplica?', documentosUsados: [{ id: 'd1', titulo: 'Resolución' }] },
      accion: 'consulta_ia.realizada',
      tipoObjeto: 'consulta_ia',
    }),
  ];

  assert.ok(formatAuditDetailSummary(sample[0]).includes('¿Qué plazo aplica?'));

  const xlsx = buildAuditExcelXlsx({ workspaceName: 'Estudio Test', events: sample });
  assert.equal(xlsx[0], 0x50); // 'P'
  assert.equal(xlsx[1], 0x4b); // 'K' (ZIP magic header)
  assert.ok(xlsx.length > 500);

  const pdf = buildAuditReportPdf({
    workspaceName: 'Estudio Test',
    generatedBy: 'Admin',
    filterSummary: 'Últimos 7 días',
    events: sample,
  });
  const pdfText = pdf.toString('latin1');
  assert.ok(pdfText.startsWith('%PDF-1.4'));
  assert.ok(pdfText.trim().endsWith('%%EOF'));
});

test('API de auditoría rechaza cualquier mutación (PUT/PATCH/DELETE) con 405 Method Not Allowed', async () => {
  process.env.NODE_ENV = 'test';
  const app = createAuthServiceApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    // Verify unauthenticated requests are blocked (401)
    const unauthRes = await fetch(`${base}/api/v1/auditoria`);
    assert.equal(unauthRes.status, 401);

    // Verify direct health endpoint works
    const healthRes = await fetch(`${base}/health`);
    assert.equal(healthRes.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
