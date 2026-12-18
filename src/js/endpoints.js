export const paths = {
    login: '/auth/iniciar-sesion',
    googleLogin: '/auth/google',
    me: '/auth/yo',
    register: '/auth/registrar',
    logout: '/auth/cerrar-sesion',
    users: '/usuarios',
    user: (id) => `/usuarios/${id}`,
    cases: '/expedientes',
    documents: '/documentos',
    document: (id) => `/documentos/${id}`,
    archive: (id) => `/documentos/${id}/archivar`,
    versions: (id) => `/documentos/${id}/versiones`,
    restoreVersion: (documentId, versionId) => `/documentos/${documentId}/versiones/${versionId}/restaurar`,
    download: (documentId, versionId) => `/documentos/${documentId}/versiones/${versionId}/descarga`,
    process: (documentId, versionId) => `/documentos/${documentId}/versiones/${versionId}/procesamiento`,
    versionText: (documentId, versionId) => `/documentos/${documentId}/versiones/${versionId}/texto`,
    categories: '/categorias',
    searches: '/busquedas',
    searchApi: '/busqueda',
    conversations: '/conversaciones',
    conversation: (id) => `/conversaciones/${id}`,
    messages: (id) => `/conversaciones/${id}/mensajes`,
    messageStream: (id) => `/conversaciones/${id}/flujo`,
    notifications: '/notificaciones',
    notificationRead: (id) => `/notificaciones/${id}/lectura`,
    notificationReadAll: '/notificaciones/lectura',
    notificationUnread: '/notificaciones/no-leidas/conteo',
    dashboard: '/dashboard',
    audit: '/auditoria',
    auditExport: '/auditoria/exportar',
    auditAiSummary: '/auditoria/resumen-ia',
    auditPeriodicSummary: '/auditoria/resumen-periodico',
    organization: '/organizacion',
};

export const viewPaths = {
    dashboard: '/dashboard',
    cases: '/expedientes',
    documents: '/documentos',
    categories: '/categorias',
    ocr: '/ocr',
    search: '/busqueda',
    assistant: '/asistente',
    users: '/usuarios',
    notifications: '/notificaciones',
    settings: '/settings/profile',
    audit: '/auditoria',
};

const pathViews = Object.entries(viewPaths).reduce((map, [view, path]) => {
    map[path] = view;
    return map;
}, { '/': 'dashboard' });

pathViews['/settings/password'] = 'settings';
pathViews['/settings/appearance'] = 'settings';

export function viewFromPath(pathname) {
    if (pathViews[pathname]) return pathViews[pathname];
    if (pathname.startsWith('/expedientes/')) return 'cases';
    if (pathname.startsWith('/documentos/')) return 'documents';
    return null;
}

export function caseIdFromPath(pathname = location.pathname) {
    const match = String(pathname || '').match(/^\/expedientes\/([^/]+)$/);
    return match ? decodeURIComponent(match[1]) : '';
}
