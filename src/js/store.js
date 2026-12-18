const root = document.documentElement;

export const apiBase = root.dataset.apiBase || '/api/v1';
export const apiMode = root.dataset.apiMode || 'demo';
export const sessionKey = 'legalcloud.session';

export const roleLabel = {
    administrator: 'Administrador',
    records_manager: 'Responsable documental',
    analyst: 'Especialista / analista',
    consultant: 'Usuario consultor',
};

export const roleDescription = {
    administrator: 'Administrador de institución',
    records_manager: 'Responsable del espacio documental',
    analyst: 'Analista del espacio de trabajo',
    consultant: 'Consultor del espacio de trabajo',
};

export const viewNames = {
    dashboard: 'Resumen',
    cases: 'Expedientes',
    documents: 'Documentos',
    categories: 'Categorías',
    ocr: 'Procesamiento',
    search: 'Búsqueda inteligente',
    assistant: 'Asistente IA',
    users: 'Usuarios y roles',
    notifications: 'Notificaciones',
    settings: 'Configuración',
    audit: 'Auditoría',
};

export const categories = [
    { id: 'cat-normas', name: 'Normativa', description: 'Resoluciones, reglamentos y circulares.', active: true },
    { id: 'cat-expedientes', name: 'Actuaciones', description: 'Escritos y anexos de cada expediente.', active: true },
];

export const caseMatters = [
    {
        id: 'constitucional',
        name: 'Derecho Constitucional',
        description: 'Acciones de amparo, hábeas corpus, hábeas data, cumplimiento y control constitucional.',
        submatters: [
            { id: 'acciones_amparo', name: 'Acciones de amparo', description: 'Protección de derechos constitucionales distintos a la libertad individual.' },
            { id: 'habeas_corpus', name: 'Hábeas corpus', description: 'Defensa de la libertad individual y derechos conexos.' },
            { id: 'habeas_data', name: 'Hábeas data', description: 'Acceso a la información pública y autodeterminación informativa.' },
            { id: 'cumplimiento', name: 'Cumplimiento', description: 'Acción de cumplimiento de normas legales o actos administrativos.' },
            { id: 'control_constitucional', name: 'Control constitucional', description: 'Inconstitucionalidad, acción popular y control difuso.' },
        ],
    },
    {
        id: 'administrativo',
        name: 'Derecho Administrativo',
        description: 'Contrataciones con el Estado, procedimientos sancionadores, licencias y contencioso-administrativo.',
        submatters: [
            { id: 'contrataciones_estado', name: 'Contrataciones con el Estado', description: 'Licitaciones, adjudicaciones, recursos ante el TCE y ejecución contractual.' },
            { id: 'procedimientos_sancionadores', name: 'Procedimientos sancionadores', description: 'Descargos, recursos administrativos y defensa ante entidades públicas.' },
            { id: 'licencias', name: 'Licencias', description: 'Autorizaciones, permisos sectoriales y trámites ante la administración.' },
            { id: 'contencioso_administrativo', name: 'Contencioso-administrativo', description: 'Impugnación judicial de resoluciones y actuaciones administrativas.' },
        ],
    },
    {
        id: 'penal',
        name: 'Derecho Penal',
        description: 'Defensa penal, delitos contra la administración pública, lavado de activos y litigación oral.',
        submatters: [
            { id: 'defensa_penal', name: 'Defensa penal', description: 'Investigación preparatoria, etapa intermedia y patrocinio penal.' },
            { id: 'delitos_admin_publica', name: 'Delitos contra la administración pública', description: 'Colusión, peculado, cohecho, negociación incompatible y afines.' },
            { id: 'lavado_activos', name: 'Lavado de activos', description: 'Defensa e investigaciones por lavado de activos y extinción de dominio.' },
            { id: 'litigacion_oral', name: 'Litigación oral', description: 'Juicios orales, audiencias de prisión preventiva y recursos penales.' },
        ],
    },
    {
        id: 'procesal',
        name: 'Derecho Procesal',
        description: 'Procesal Civil, Procesal Penal, Procesal Constitucional y Procesal Laboral (litigio judicial).',
        submatters: [
            { id: 'procesal_civil', name: 'Procesal Civil', description: 'Litigio judicial civil, medidas cautelares, apelaciones y casación.' },
            { id: 'procesal_penal', name: 'Procesal Penal', description: 'Trámite y estrategia procesal bajo el Nuevo Código Procesal Penal.' },
            { id: 'procesal_constitucional', name: 'Procesal Constitucional', description: 'Procesos constitucionales ante el Poder Judicial y Tribunal Constitucional.' },
            { id: 'procesal_laboral', name: 'Procesal Laboral (litigio judicial)', description: 'Litigio bajo la Nueva Ley Procesal del Trabajo.' },
        ],
    },
    {
        id: 'tributario',
        name: 'Derecho Tributario',
        description: 'Fiscalizaciones SUNAT, planeamiento fiscal, reclamaciones y apelaciones ante el Tribunal Fiscal.',
        submatters: [
            { id: 'fiscalizaciones_sunat', name: 'Fiscalizaciones SUNAT', description: 'Atención de requerimientos, auditorías y verificaciones tributarias.' },
            { id: 'planeamiento_fiscal', name: 'Planeamiento fiscal', description: 'Estructuración tributaria preventiva y consultas fiscales.' },
            { id: 'reclamaciones', name: 'Reclamaciones', description: 'Recursos de reclamación contra resoluciones de determinación y multa.' },
            { id: 'apelaciones_tribunal_fiscal', name: 'Apelaciones ante el Tribunal Fiscal', description: 'Apelaciones, quejas y litigio tributario de segunda instancia.' },
        ],
    },
    {
        id: 'internacional_publico',
        name: 'Derecho Internacional Público',
        description: 'Tratados, extradiciones y litigios ante el Sistema Interamericano de Derechos Humanos.',
        submatters: [
            { id: 'tratados', name: 'Tratados', description: 'Interpretación y aplicación de convenios y tratados internacionales.' },
            { id: 'extradiciones', name: 'Extradiciones', description: 'Procedimientos de extradición activa y pasiva, y cooperación judicial.' },
            { id: 'sistema_interamericano_ddhh', name: 'Litigios ante el Sistema Interamericano de Derechos Humanos', description: 'Peticiones ante la CIDH y casos ante la Corte IDH.' },
        ],
    },
    {
        id: 'municipal_regional',
        name: 'Derecho Municipal y Regional',
        description: 'Ordenanzas, zonificación, habilitaciones, tributación local y permisos municipales.',
        submatters: [
            { id: 'ordenanzas', name: 'Ordenanzas', description: 'Normativa municipal y regional, impugnaciones y barreras burocráticas.' },
            { id: 'zonificacion', name: 'Zonificación', description: 'Cambios de zonificación, parámetros urbanísticos y compatibilidad de uso.' },
            { id: 'habilitaciones', name: 'Habilitaciones', description: 'Habilitaciones urbanas y licencias de edificación.' },
            { id: 'tributacion_local', name: 'Tributación local', description: 'Impuesto predial, alcabala, arbitrios y procedimientos ante el SAT.' },
            { id: 'permisos_municipales', name: 'Permisos municipales', description: 'Licencias de funcionamiento, anuncios e inspecciones ITSE.' },
        ],
    },
    {
        id: 'civil',
        name: 'Derecho Civil',
        description: 'Personas y Acto Jurídico (nulidades), Familia (divorcios, alimentos, tenencia), Sucesiones (herencias, testamentos), Reales (propiedad, desalojos, prescripción) y Contratos/Obligaciones (indemnizaciones, compraventas).',
        submatters: [
            { id: 'personas_acto_juridico', name: 'Personas y Acto Jurídico (nulidades)', description: 'Nulidad y anulabilidad de acto jurídico, capacidad y derechos de las personas.' },
            { id: 'familia', name: 'Familia (divorcios, alimentos, tenencia)', description: 'Divorcios, pensión de alimentos, tenencia, régimen de visitas y filiación.' },
            { id: 'sucesiones', name: 'Sucesiones (herencias, testamentos)', description: 'Sucesión intestada, testamentos, partición de herencia y petición de herencia.' },
            { id: 'reales', name: 'Reales (propiedad, desalojos, prescripción)', description: 'Reivindicación, mejor derecho de propiedad, desalojos y prescripción adquisitiva.' },
            { id: 'contratos_obligaciones', name: 'Contratos/Obligaciones (indemnizaciones, compraventas)', description: 'Responsabilidad civil, indemnizaciones, compraventas y resolución contractual.' },
        ],
    },
    {
        id: 'comercial_mercantil',
        name: 'Derecho Comercial / Mercantil',
        description: 'Títulos valores (letras, pagarés, cheques) y operaciones mercantiles.',
        submatters: [
            { id: 'titulos_valores', name: 'Títulos valores (letras, pagarés, cheques)', description: 'Cobranza ejecutiva, protesto y ejecución de títulos valores.' },
            { id: 'operaciones_mercantiles', name: 'Operaciones mercantiles', description: 'Contratos mercantiles, distribución, franquicia y suministro.' },
        ],
    },
    {
        id: 'societario_corporativo',
        name: 'Derecho Societario y Corporativo',
        description: 'Constitución de empresas, fusiones/escisiones (M&A), juntas de accionistas y gobierno corporativo.',
        submatters: [
            { id: 'constitucion_empresas', name: 'Constitución de empresas', description: 'Constitución societaria, estatutos, aumentos de capital y poderes.' },
            { id: 'fusiones_escisiones', name: 'Fusiones/escisiones (M&A)', description: 'Adquisiciones, fusiones, escisiones, reorganización y due diligence.' },
            { id: 'juntas_accionistas', name: 'Juntas de accionistas', description: 'Convocatorias, actas, acuerdos societarios e impugnaciones.' },
            { id: 'gobierno_corporativo', name: 'Gobierno corporativo', description: 'Pactos de accionistas, directorio y buenas prácticas corporativas.' },
        ],
    },
    {
        id: 'concursal',
        name: 'Derecho Concursal',
        description: 'Reestructuración patrimonial, insolvencias y liquidación de empresas (INDECOPI).',
        submatters: [
            { id: 'reestructuracion_patrimonial', name: 'Reestructuración patrimonial', description: 'Planes de reestructuración y juntas de acreedores ante INDECOPI.' },
            { id: 'insolvencias', name: 'Insolvencias', description: 'Procedimientos concursales ordinarios, preventivos y reconocimiento de créditos.' },
            { id: 'liquidacion_empresas', name: 'Liquidación de empresas (INDECOPI)', description: 'Disolución, liquidación concursal y quiebra judicial.' },
        ],
    },
    {
        id: 'bancario_financiero_seguros',
        name: 'Derecho Bancario, Financiero y Seguros',
        description: 'Contratos financieros, fideicomisos, regulación bancaria y reclamos por siniestros.',
        submatters: [
            { id: 'contratos_financieros', name: 'Contratos financieros', description: 'Créditos sindicados, leasing, factoring y garantías bancarias.' },
            { id: 'fideicomisos', name: 'Fideicomisos', description: 'Estructuración y ejecución de fideicomisos de garantía y administración.' },
            { id: 'regulacion_bancaria', name: 'Regulación bancaria', description: 'Cumplimiento normativo ante la SBS y el mercado de valores.' },
            { id: 'reclamos_siniestros', name: 'Reclamos por siniestros', description: 'Cobertura de pólizas, indemnizaciones y controversias con aseguradoras.' },
        ],
    },
    {
        id: 'internacional_privado',
        name: 'Derecho Internacional Privado',
        description: 'Exequátur (reconocimiento de sentencias extranjeras), contratos y familia internacional.',
        submatters: [
            { id: 'exequatur', name: 'Exequátur (reconocimiento de sentencias extranjeras)', description: 'Homologación y ejecución de sentencias y laudos extranjeros.' },
            { id: 'contratos_internacionales', name: 'Contratos internacionales', description: 'Ley aplicable, jurisdicción y comercio transfronterizo.' },
            { id: 'familia_internacional', name: 'Familia internacional', description: 'Divorcios, alimentos y restitución internacional de menores.' },
        ],
    },
    {
        id: 'laboral',
        name: 'Derecho Laboral',
        description: 'Individual (despidos, beneficios sociales, inspecciones SUNAFIL) y Colectivo (sindicatos, convenios, huelgas).',
        submatters: [
            { id: 'laboral_individual', name: 'Individual (despidos, beneficios sociales, inspecciones SUNAFIL)', description: 'Despidos, reposición, liquidación de beneficios sociales y fiscalización SUNAFIL.' },
            { id: 'laboral_colectivo', name: 'Colectivo (sindicatos, convenios, huelgas)', description: 'Negociación colectiva, sindicatos, convenios colectivos y huelgas.' },
        ],
    },
    {
        id: 'seguridad_social',
        name: 'Derecho de la Seguridad Social',
        description: 'Pensiones (ONP/AFP), prestaciones de salud (EsSalud/EPS) y seguros de riesgo (SCTR).',
        submatters: [
            { id: 'pensiones', name: 'Pensiones (ONP/AFP)', description: 'Jubilación, invalidez, viudez, desafiliación y recálculo pensionario.' },
            { id: 'prestaciones_salud', name: 'Prestaciones de salud (EsSalud/EPS)', description: 'Subsidios, cobertura de salud y reclamos ante EsSalud o EPS.' },
            { id: 'seguros_riesgo_sctr', name: 'Seguros de riesgo (SCTR)', description: 'Accidentes de trabajo, enfermedades profesionales y cobertura SCTR.' },
        ],
    },
    {
        id: 'ambiental_recursos',
        name: 'Derecho Ambiental y Recursos Naturales',
        description: 'Fiscalización ambiental (OEFA), minería, hidrocarburos, energía y recursos hídricos.',
        submatters: [
            { id: 'fiscalizacion_ambiental', name: 'Fiscalización ambiental (OEFA)', description: 'Procedimientos sancionadores ambientales, EIA y certificaciones.' },
            { id: 'mineria', name: 'Minería', description: 'Concesiones mineras, permisos sectoriales y contratos mineros.' },
            { id: 'hidrocarburos', name: 'Hidrocarburos', description: 'Regulación sectorial, contratos y supervisión en hidrocarburos.' },
            { id: 'energia', name: 'Energía', description: 'Generación, transmisión, distribución eléctrica y OSINERGMIN.' },
            { id: 'recursos_hidricos', name: 'Recursos hídricos', description: 'Licencias de uso de agua y procedimientos ante la ANA.' },
        ],
    },
    {
        id: 'consumidor_competencia',
        name: 'Derecho del Consumidor y Competencia',
        description: 'Protección al consumidor, libre competencia, competencia desleal y propiedad intelectual (INDECOPI).',
        submatters: [
            { id: 'proteccion_consumidor', name: 'Protección al consumidor', description: 'Reclamos, denuncias y procedimientos ante INDECOPI.' },
            { id: 'libre_competencia', name: 'Libre competencia', description: 'Control de concentraciones, cárteles y abuso de posición de dominio.' },
            { id: 'competencia_desleal', name: 'Competencia desleal', description: 'Publicidad engañosa, actos de confusión y denigración.' },
            { id: 'propiedad_intelectual', name: 'Propiedad intelectual (INDECOPI)', description: 'Registro y defensa de marcas, patentes y derechos de autor.' },
        ],
    },
    {
        id: 'agrario_comunidades',
        name: 'Derecho Agrario y de Comunidades',
        description: 'Saneamiento de tierras rurales, comunidades campesinas/nativas y regulación agroindustrial.',
        submatters: [
            { id: 'saneamiento_tierras_rurales', name: 'Saneamiento de tierras rurales', description: 'Titulación, linderos y regularización registral de predios rurales.' },
            { id: 'comunidades_campesinas_nativas', name: 'Comunidades campesinas/nativas', description: 'Acuerdos comunales, servidumbres, consulta previa y tierras comunales.' },
            { id: 'regulacion_agroindustrial', name: 'Regulación agroindustrial', description: 'Régimen agrario, contratos agroindustriales y sanidad agraria.' },
        ],
    },
    {
        id: 'digital_proteccion_datos',
        name: 'Derecho Digital y Protección de Datos',
        description: 'Privacidad de datos personales, comercio electrónico, delitos informáticos y regulación tecnológica.',
        submatters: [
            { id: 'privacidad_datos_personales', name: 'Privacidad de datos personales', description: 'Adecuación a la LPDP, registro de bancos de datos y ANPD.' },
            { id: 'comercio_electronico', name: 'Comercio electrónico', description: 'Términos y condiciones, contratación digital y plataformas.' },
            { id: 'delitos_informaticos', name: 'Delitos informáticos', description: 'Fraude informático, suplantación de identidad y evidencia digital.' },
            { id: 'regulacion_tecnologica', name: 'Regulación tecnológica', description: 'Software, propiedad digital, IA, fintech y ciberseguridad.' },
        ],
    },
    {
        id: 'compliance_prevencion',
        name: 'Compliance y Prevención',
        description: 'Prevención de lavado de activos (SPLAFT), programas de cumplimiento y responsabilidad penal corporativa.',
        submatters: [
            { id: 'prevencion_lavado_splaft', name: 'Prevención de lavado de activos (SPLAFT)', description: 'Implementación SPLAFT, oficiales de cumplimiento y UIF.' },
            { id: 'programas_cumplimiento', name: 'Programas de cumplimiento', description: 'Matrices de riesgos, canales de denuncia y políticas anticorrupción.' },
            { id: 'responsabilidad_penal_corporativa', name: 'Responsabilidad penal corporativa', description: 'Modelos de prevención (Ley 30424) e investigaciones internas.' },
        ],
    },
    {
        id: 'marc',
        name: 'Resolución Alternativa de Conflictos (MARC)',
        description: 'Arbitraje comercial, arbitraje con el Estado, conciliación extrajudicial y JRD.',
        submatters: [
            { id: 'arbitraje_comercial', name: 'Arbitraje comercial', description: 'Arbitrajes nacionales e internacionales en materia comercial y civil.' },
            { id: 'arbitraje_estado', name: 'Arbitraje con el Estado', description: 'Controversias en contrataciones públicas, obras y concesiones.' },
            { id: 'conciliacion_extrajudicial', name: 'Conciliación extrajudicial', description: 'Acuerdos conciliatorios previos o alternativos al proceso judicial.' },
            { id: 'jrd', name: 'JRD', description: 'Juntas de Resolución de Disputas en contratos de obra pública y privada.' },
        ],
    },
    {
        id: 'inmobiliario_construccion',
        name: 'Derecho Inmobiliario y Construcción',
        description: 'Saneamiento físico-legal de predios, independizaciones, declaratorias de fábrica y contratos de obra.',
        submatters: [
            { id: 'saneamiento_predios', name: 'Saneamiento físico-legal de predios', description: 'Estudios de títulos, rectificación de áreas y regularización SUNARP.' },
            { id: 'independizaciones', name: 'Independizaciones', description: 'Subdivisiones, acumulaciones e independización de unidades inmobiliarias.' },
            { id: 'declaratorias_fabrica', name: 'Declaratorias de fábrica', description: 'Inscripción de edificaciones, reglamentos internos y juntas de propietarios.' },
            { id: 'contratos_obra', name: 'Contratos de obra', description: 'Contratos EPC, fideicomisos inmobiliarios y controversias de construcción.' },
        ],
    },
];

export const allSubMatters = caseMatters.flatMap((matter) =>
    matter.submatters.map((sub) => ({ ...sub, matterId: matter.id, matterName: matter.name })),
);

export function findMatter(id) {
    return caseMatters.find((item) => item.id === id) || null;
}

export function findSubMatter(id) {
    return allSubMatters.find((item) => item.id === id) || null;
}

export function subMattersFor(matterId) {
    return findMatter(matterId)?.submatters || [];
}

export const cases = [
    { id: 'case-018', reference: 'EXP-2024-018', title: 'Revisión normativa de contratación pública', matter: 'administrativo', subMatter: 'contrataciones_estado', status: 'in_review', documents: 18, owner: 'Mariana García', updated: 'Hoy, 10:42' },
    { id: 'case-011', reference: 'EXP-2024-011', title: 'Procedimiento de licencias ambientales', matter: 'ambiental_recursos', subMatter: 'fiscalizacion_ambiental', status: 'open', documents: 32, owner: 'Diego Navarro', updated: 'Hoy, 09:18' },
    { id: 'case-023', reference: 'EXP-2024-023', title: 'Protección de datos personales', matter: 'digital_proteccion_datos', subMatter: 'privacidad_datos_personales', status: 'open', documents: 11, owner: 'Lucía Torres', updated: 'Ayer, 16:35' },
    { id: 'case-007', reference: 'EXP-2023-007', title: 'Inspección SUNAFIL — Beneficios sociales', matter: 'laboral', subMatter: 'laboral_individual', status: 'closed', documents: 46, owner: 'Mariana García', updated: '14 oct, 12:10' },
    { id: 'case-025', reference: 'EXP-2026-025', title: 'Actualización de lineamientos corporativos', matter: 'societario_corporativo', subMatter: 'gobierno_corporativo', status: 'draft', documents: 4, owner: 'Andrés Ríos', updated: '13 oct, 15:24' },
];

export const documents = [
    { id: 'doc-1', title: 'Resolución 118/2024 — Requisitos de contratación', caseId: 'case-018', caseName: 'Contratación pública', type: 'PDF', status: 'indexed', date: '16 oct 2026', size: '2.4 MB', owner: 'Mariana García' },
    { id: 'doc-2', title: 'Reglamento de compras y suministros', caseId: 'case-018', caseName: 'Contratación pública', type: 'PDF', status: 'indexed', date: '15 oct 2026', size: '1.8 MB', owner: 'Diego Navarro' },
    { id: 'doc-3', title: 'Informe técnico de impacto ambiental', caseId: 'case-011', caseName: 'Licencias ambientales', type: 'DOCX', status: 'processing', date: '15 oct 2026', size: '856 KB', owner: 'Lucía Torres' },
    { id: 'doc-4', title: 'Circular 07 — Protección de datos', caseId: 'case-023', caseName: 'Protección de datos', type: 'PDF', status: 'indexed', date: '14 oct 2026', size: '640 KB', owner: 'Mariana García' },
    { id: 'doc-5', title: 'Anexo II — Matriz de evaluación', caseId: 'case-018', caseName: 'Contratación pública', type: 'XLS', status: 'review', date: '14 oct 2026', size: '312 KB', owner: 'Andrés Ríos' },
    { id: 'doc-6', title: 'Acta de resolución de expediente', caseId: 'case-007', caseName: 'Recursos administrativos', type: 'PDF', status: 'indexed', date: '12 oct 2026', size: '1.1 MB', owner: 'Diego Navarro' },
];

export const users = [
    { initials: 'MG', name: 'Mariana García', email: 'mariana@navarro.legal', role: 'Administradora', status: 'Activo' },
    { initials: 'DN', name: 'Diego Navarro', email: 'diego@navarro.legal', role: 'Responsable documental', status: 'Activo' },
    { initials: 'LT', name: 'Lucía Torres', email: 'lucia@navarro.legal', role: 'Especialista / analista', status: 'Activo' },
    { initials: 'AR', name: 'Andrés Ríos', email: 'andres@navarro.legal', role: 'Usuario consultor', status: 'Invitado' },
];

export const state = {
    view: 'dashboard',
    filter: 'all',
    matterFilter: 'all',
    subMatterFilter: 'all',
    categoryFilter: 'all',
    query: '',
    searchHits: null,
    conversationId: null,
    conversations: [],
    chat: [],
    assistantCaseId: '',
    assistantDocumentId: '',
    assistantCaseQuery: '',
    assistantDocumentQuery: '',
    assistantLibraryCollapsed: false,
    assistantExpandedCases: {},
    assistantPreviewText: '',
    assistantPreviewStatus: 'idle',
    assistantLibraryWidth: 280,
    assistantChatWidth: 420,
    assistantBusy: false,
    user: null,
    organization: null,
    metrics: null,
    activity: [],
    notifications: [],
    selectedCaseId: '',
    caseRows: null,
    documentRows: null,
    caseDocuments: null,
    caseDetail: null,
    caseLoading: false,
    searchMode: 'hybrid',
    searchCaseId: '',
    auditActor: '',
    auditAction: '',
    auditResource: '',
    auditCaseId: '',
    auditFrom: '',
    auditTo: '',
    auditFiltersMeta: { users: [], cases: [], actions: [] },
    auditScope: null,
    auditAiQuestion: '',
    auditAiLoading: false,
    auditAiError: '',
    auditAiResult: null,
    auditPeriodicBusy: false,
    auditPeriodicResult: null,
    auditExpandedIds: {},
    notificationUnread: false,
    unreadCount: 0,
    paging: {
        cases: { page: 1, lastPage: 1, total: 0 },
        documents: { page: 1, lastPage: 1, total: 0 },
        audit: { page: 1, lastPage: 1, total: 0 },
        notifications: { page: 1, lastPage: 1, total: 0 },
        search: { page: 1, lastPage: 1, total: 0 },
    },
};

export function content() {
    return document.querySelector('#page-content');
}

export function readSession() {
    try {
        return JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
    } catch {
        return null;
    }
}

export function writeSession(session) {
    sessionStorage.setItem(sessionKey, JSON.stringify(session));
}

export function clearSession() {
    sessionStorage.removeItem(sessionKey);
    state.user = null;
    state.organization = null;
}

const permissionsByRole = {
    administrator: ['users.manage', 'cases.read', 'cases.write', 'documents.read', 'documents.write', 'documents.process', 'categories.read', 'categories.manage', 'search.use', 'assistant.use', 'audit.read', 'notifications.read'],
    records_manager: ['cases.read', 'cases.write', 'documents.read', 'documents.write', 'documents.process', 'categories.read', 'search.use', 'assistant.use', 'audit.read', 'notifications.read'],
    analyst: ['cases.read', 'cases.write', 'documents.read', 'documents.write', 'documents.process', 'categories.read', 'search.use', 'assistant.use', 'notifications.read'],
    consultant: ['cases.read', 'documents.read', 'categories.read', 'search.use', 'assistant.use', 'notifications.read'],
};

const demoPermissions = [
    'users.manage', 'cases.read', 'cases.write', 'documents.read', 'documents.write', 'documents.process',
    'categories.read', 'categories.manage', 'search.use', 'assistant.use', 'audit.read', 'notifications.read',
];

const freePlanPermissions = new Set([
    'users.manage', 'cases.read', 'cases.write', 'documents.read', 'documents.write',
    'categories.read', 'categories.manage', 'audit.read', 'notifications.read',
]);

export function isAdmin() {
    return apiMode === 'demo' || state.user?.role === 'administrator';
}

export function permissions() {
    if (apiMode === 'demo') return demoPermissions;
    const granted = Array.isArray(state.user?.permissions)
        ? state.user.permissions
        : (permissionsByRole[state.user?.role] || permissionsByRole.consultant);
    const plan = state.user?.plan || state.organization?.plan || 'free';
    if (plan === 'free') return granted.filter((permission) => freePlanPermissions.has(permission));
    return granted;
}

export function can(permission) {
    return permissions().includes(permission);
}

export function canCustomizeAppearance() {
    return state.user?.role !== 'consultant';
}

export function canWrite() {
    return can('cases.write') || can('documents.write');
}

export function canAudit() {
    if (apiMode === 'demo') return true;
    const role = state.user?.role;
    return (role === 'administrator' || role === 'records_manager') && can('audit.read');
}

export function canManageUsers() {
    return isAdmin() && can('users.manage');
}

export function allowedViews() {
    const views = ['dashboard', 'settings'];
    if (can('cases.read')) views.push('cases');
    if (can('documents.read')) views.push('documents');
    if (can('documents.process')) views.push('ocr');
    if (can('search.use')) views.push('search');
    if (can('assistant.use')) views.push('assistant');
    if (can('notifications.read')) views.push('notifications');
    if (isAdmin() && can('users.manage')) views.push('users');
    if (isAdmin() && can('categories.manage')) views.push('categories');
    if (canAudit()) views.push('audit');
    return views;
}
