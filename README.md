# LegalCloud — puesta en marcha local

Guía para dejar la aplicación funcionando en Windows con PowerShell. El código Laravel está en `Legalcc2`. Todos los comandos, salvo los de MySQL, se ejecutan dentro de esa carpeta.

La aplicación queda en http://127.0.0.1:8000/.

## Requisitos

Instala esto antes de empezar y comprueba que cada comando responde en PowerShell:

| Herramienta | Comprobar | Versión |
| --- | --- | --- |
| PHP | `php -v` | 8.3 o superior |
| Composer | `composer -V` | 2.x |
| Node.js | `node -v` | 18 o superior |
| npm | `npm -v` | el que trae Node |
| MySQL o MariaDB | ver el paso 3 | MySQL 8 o MariaDB 10.4+, en el puerto 3306 |

PHP tiene que incluir `openssl`, `pdo_mysql`, `mbstring`, `tokenizer`, `xml`, `ctype`, `fileinfo` y `zip`. En PowerShell:

```powershell
php -m | Select-String "openssl|pdo_mysql|mbstring|tokenizer|xml|fileinfo|zip"
```

Si falta alguna, actívala en el `php.ini` que usa esa instalación (`php --ini` muestra la ruta) y abre una terminal nueva.

MySQL puede ser el de [XAMPP](https://www.apachefriends.org/), Laragon o MariaDB instalado aparte. Tiene que estar **en marcha** antes del paso 3. En XAMPP, abre el panel y pulsa Start en MySQL.

## 1. Clonar el repositorio

```powershell
git clone https://github.com/ArontiDumpti/LegalCloudv6.git
cd LegalCloudv6\Legalcc2
```

Si ya tienes el proyecto en otra carpeta, entra directo en su `Legalcc2`. El resto de la guía asume que la terminal está ahí.

## 2. Dependencias de PHP y archivo de entorno

```powershell
composer install
copy .env.example .env
php artisan key:generate
```

- `composer install` descarga Laravel y el resto de paquetes PHP en `vendor`.
- `copy` crea `.env` a partir de la plantilla. Si `.env` ya existe, no lo sobrescribas.
- `php artisan key:generate` escribe `APP_KEY` en `.env`. Hazlo una sola vez. Si regeneras esa clave después de haber guardado datos, la aplicación no podrá descifrarlos.

`.env` ya apunta a esta base local:

| Variable | Valor |
| --- | --- |
| `DB_CONNECTION` | `mysql` |
| `DB_HOST` | `127.0.0.1` |
| `DB_PORT` | `3306` |
| `DB_DATABASE` | `legalcloud` |
| `DB_USERNAME` | `legalcloud` |
| `DB_PASSWORD` | `elige-una-clave-local` |

La contraseña del paso 3 tiene que ser exactamente la de `DB_PASSWORD`. Si la cambias, cámbiala en los dos sitios.

`DB_HOST` es `127.0.0.1`, no `localhost`. En MySQL son dos cuentas distintas. El usuario hay que crearlo para las dos, o la migración responde `Access denied` aunque el usuario exista.

PostgreSQL y la clave de OpenAI no hacen falta para arrancar. En `.env` dejan `VECTOR_DB_ENABLED=false` y `LEGALCLOUD_LLM_ENABLED=false`. La búsqueda híbrida funciona igual con el texto guardado en MySQL.

## 3. Base de datos

Crea la base `legalcloud` y el usuario de `.env` para `localhost` y para `127.0.0.1`.

Si `mysql` está en el PATH y root no tiene contraseña:

```powershell
mysql -u root -e "CREATE DATABASE IF NOT EXISTS legalcloud CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; CREATE USER IF NOT EXISTS 'legalcloud'@'localhost' IDENTIFIED BY 'elige-una-clave-local'; CREATE USER IF NOT EXISTS 'legalcloud'@'127.0.0.1' IDENTIFIED BY 'elige-una-clave-local'; GRANT ALL PRIVILEGES ON legalcloud.* TO 'legalcloud'@'localhost'; GRANT ALL PRIVILEGES ON legalcloud.* TO 'legalcloud'@'127.0.0.1'; FLUSH PRIVILEGES;"
```

Si root tiene contraseña, añade `-p` y escríbela cuando la pida:

```powershell
mysql -u root -p -e "CREATE DATABASE IF NOT EXISTS legalcloud CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; CREATE USER IF NOT EXISTS 'legalcloud'@'localhost' IDENTIFIED BY 'elige-una-clave-local'; CREATE USER IF NOT EXISTS 'legalcloud'@'127.0.0.1' IDENTIFIED BY 'elige-una-clave-local'; GRANT ALL PRIVILEGES ON legalcloud.* TO 'legalcloud'@'localhost'; GRANT ALL PRIVILEGES ON legalcloud.* TO 'legalcloud'@'127.0.0.1'; FLUSH PRIVILEGES;"
```

Con XAMPP, `mysql` no suele estar en el PATH. Usa la ruta de tu instalación (cámbiala si XAMPP no está en `C:\xampp`):

```powershell
& "C:\xampp\mysql\bin\mysql.exe" -u root -e "CREATE DATABASE IF NOT EXISTS legalcloud CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; CREATE USER IF NOT EXISTS 'legalcloud'@'localhost' IDENTIFIED BY 'elige-una-clave-local'; CREATE USER IF NOT EXISTS 'legalcloud'@'127.0.0.1' IDENTIFIED BY 'elige-una-clave-local'; GRANT ALL PRIVILEGES ON legalcloud.* TO 'legalcloud'@'localhost'; GRANT ALL PRIVILEGES ON legalcloud.* TO 'legalcloud'@'127.0.0.1'; FLUSH PRIVILEGES;"
```

Si el usuario ya existía solo como `'legalcloud'@'localhost'`, el `CREATE USER` de `127.0.0.1` sigue haciendo falta. Vuelve a ejecutar el bloque.

Aplica las tablas:

```powershell
php artisan migrate --force
```

La primera vez crea el esquema, incluidas sesiones, caché y la columna de plan. Si vuelves a ejecutarlo y todo está al día, responde `Nothing to migrate`.

## 4. Frontend

Sin este paso, http://127.0.0.1:8000/ responde 500 porque falta `public/mix-manifest.json`. Esos archivos no van en el repositorio.

En Windows, npm a veces no encuentra los certificados del sistema. Esta variable lo evita. Tiene que estar en la misma ventana donde ejecutas npm:

```powershell
$env:NODE_OPTIONS="--use-system-ca"
npm ci
npm run build
```

`npm ci` instala las dependencias de `package-lock.json`. `npm run build` compila CSS y JavaScript con Laravel Mix y genera `public/mix-manifest.json`, `public/css/app.css` y `public/js/app.js`.

## 5. Servidor

```powershell
php artisan serve --host=127.0.0.1 --port=8000
```

Deja esa terminal abierta. Cuando veas `Server running on [http://127.0.0.1:8000]`, abre esa dirección en el navegador. Para detenerlo, pulsa `Ctrl+C` en esa misma terminal.

Si el puerto 8000 ya está ocupado:

```powershell
php artisan serve --host=127.0.0.1 --port=8001
```

Y en `.env` cambia `APP_URL` a `http://127.0.0.1:8001`.

La cola local es `sync`. No hace falta un segundo proceso para extraer texto de un PDF.

## 6. Primera cuenta

Hay dos accesos distintos.

### Superadmin de la plataforma

Crea los espacios (tenants) y elige el plan. La contraseña se pide en la consola: no se muestra mientras escribes, el cursor parece quieto, y debe tener al menos 12 caracteres. Pulsa Enter al terminar.

```powershell
php artisan legalcloud:bootstrap-superadmin root@legalcloud.platform --name="Super Admin"
```

Ejecútalo en otra terminal, dentro de `Legalcc2`, mientras `php artisan serve` sigue en la primera. Entra en http://127.0.0.1:8000/superadmin/login.

Desde ahí crea el espacio y su administrador. Free incluye expedientes, biblioteca, 3 cuentas y 1 GB, sin OCR, búsqueda ni asistente. Pro y Enterprise añaden esas funciones. El plan se puede cambiar después en la ficha del tenant.

### Administrador de un solo espacio

Si solo quieres una organización, sin pasar por el panel:

```powershell
php artisan legalcloud:bootstrap "Nombre del despacho" admin@example.com --name="Nombre del administrador"
```

También pide la contraseña en silencio y exige 12 caracteres. Esa cuenta entra en http://127.0.0.1:8000/ y queda en plan Free. Para OCR, búsqueda y asistente, un superadmin tiene que pasar ese espacio a Pro.

## Comprobar que arrancó

1. MySQL está en marcha.
2. `php artisan migrate --force` terminó sin `Access denied`.
3. Existen `Legalcc2\public\mix-manifest.json` y `Legalcc2\public\js\app.js`.
4. `php artisan serve` muestra `Server running on [http://127.0.0.1:8000]`.
5. El navegador abre esa URL y muestra la portada, no un error 500.
6. http://127.0.0.1:8000/superadmin/login abre el acceso de plataforma.

## Si algo falla

**`SQLSTATE[HY000] [2002]` o “connection refused”.** MySQL no está encendido o no escucha en `127.0.0.1:3306`. Arranca el servicio y vuelve a ejecutar `php artisan migrate --force`.

**`SQLSTATE[HY000] [1045] Access denied for user 'legalcloud'@'127.0.0.1'`.** Falta la cuenta de `127.0.0.1`, o la clave no es `elige-una-clave-local`. Repite el `CREATE USER` y el `GRANT` del paso 3 para `'legalcloud'@'127.0.0.1'`. No basta con haber creado `'legalcloud'@'localhost'`.

**`SQLSTATE[HY000] [1044] Access denied` o `CREATE command denied`.** El usuario no puede crear la base. Entra como root y vuelve a ejecutar el `GRANT` del paso 3.

**`SQLSTATE[42S02]` mencionando `sessions` o `cache`.** Falta migrar. Ejecuta `php artisan migrate --force` y reinicia `php artisan serve`.

**Error 500 al abrir la web, y `storage\logs\laravel.log` menciona `mix-manifest.json`.** Falta el paso 4. Ejecuta `npm ci` y `npm run build` dentro de `Legalcc2`.

**El comando de la cuenta se queda parado y no deja escribir.** Está pidiendo la contraseña. No aparece en pantalla. Escribe al menos 12 caracteres y pulsa Enter.

**`php` o `composer` no se reconocen.** No están en el PATH. Instálalos, o abre la terminal que trae tu entorno (Herd, Laragon o XAMPP) y repite los comandos desde ahí.

**`npm ci` falla por certificados en Windows.** En esa misma ventana: `$env:NODE_OPTIONS="--use-system-ca"` y luego `npm ci`.

**La búsqueda o el OCR no aparecen después de entrar.** El espacio está en Free. Entra como superadmin, abre el tenant y cámbialo a Pro. Quien ya tenía la sesión abierta debe volver a iniciar sesión.

Más detalle de API, cifrado y búsqueda está en `Legalcc2/docs/`.

## Servicio de identidad

La aplicación de arriba sigue siendo la que abre el navegador. El primer servicio separado vive en `services/iam` y guarda organizaciones, usuarios, roles y tokens en su propia base. Mientras `IAM_BASE_URL` no esté en el `.env` de `Legalcc2`, el inicio de sesión no cambia.

Para dejarlo escuchando en http://127.0.0.1:8010, desde la raíz del repositorio:

```powershell
cd services\iam
copy .env.example .env
php -r "echo 'IAM_APP_KEY=base64:'.base64_encode(random_bytes(32)).PHP_EOL;"
php -S 127.0.0.1:8010 -t public public/index.php
```

Sustituye `IAM_APP_KEY` del `.env` por la línea que imprimió el comando. Inventa también un `IAM_SERVICE_TOKEN` largo y copia ese mismo valor en `Legalcc2\.env`.

Crea la base `legalcloud_iam` solo si cambias `IAM_DB_DRIVER` a `mysql`. Con el valor de ejemplo, el servicio usa un archivo SQLite en `services\iam\storage`.

Cuando el servicio ya responde en `/v1/salud`, copia los espacios que ya existen y recién entonces enciende el reenvío:

```powershell
cd Legalcc2
php artisan legalcloud:iam-import
```

En `Legalcc2\.env`:

```text
IAM_BASE_URL=http://127.0.0.1:8010
IAM_SERVICE_TOKEN=el-mismo-token-del-servicio
```

A partir de ahí, crear cuenta, entrar y cerrar sesión pasan por el servicio. La cuenta creada en la portada sigue siendo Free. Expedientes, documentos y el panel de superadmin siguen en la aplicación.
