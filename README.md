# FENIX Delivery

Aplicación web en español para registrar, asignar y seguir pedidos de delivery, compartirlos por WhatsApp y descargar reportes mensuales en Excel.

## Ejecución rápida con Docker y PostgreSQL

Requiere Docker Desktop con Docker Compose.

1. Copia el archivo de variables de ejemplo y crea una contraseña aleatoria:

```powershell
Copy-Item .env.example .env
$secret = node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
(Get-Content .env) -replace '^POSTGRES_PASSWORD=.*$', "POSTGRES_PASSWORD=$secret" | Set-Content .env
```

2. Construye e inicia la aplicación y PostgreSQL:

```powershell
docker compose up -d --build
```

La aplicación aplica las migraciones al iniciar. Espera a que los servicios estén saludables:

```powershell
docker compose ps
```

3. Crea la primera cuenta de administrador. Elige un usuario y contraseña propios:

```powershell
$env:ADMIN_USERNAME = "admin"
$env:ADMIN_NAME = "Administrador"
$env:ADMIN_PASSWORD = "Admin123"
docker compose exec -e "ADMIN_USERNAME=$env:ADMIN_USERNAME" -e "ADMIN_NAME=$env:ADMIN_NAME" -e "ADMIN_PASSWORD=$env:ADMIN_PASSWORD" app npm run create-admin
Remove-Item Env:ADMIN_USERNAME,Env:ADMIN_NAME,Env:ADMIN_PASSWORD
```

Abre `http://localhost:3000`. Usa una contraseña de administrador de 12 a 128 caracteres.

Los pedidos y cuentas se guardan en PostgreSQL en el volumen Docker `postgres_data`. `docker compose down` detiene los servicios sin borrar la información. **No uses `docker compose down -v` si quieres conservar la base de datos.**

El Compose local deja `COOKIE_SECURE=false` para que el inicio de sesión funcione en `http://localhost:3000`. En un despliegue servido directamente por HTTPS, configura `COOKIE_SECURE=true` en `.env`.

Comandos útiles:

```powershell
docker compose logs -f app
docker compose logs -f db
docker compose down
```

## Desarrollo local con SQLite

Para ejecutar sin Docker, necesitas Node.js 20 o superior y npm:

```powershell
npm install
$env:ADMIN_USERNAME = "admin"
$env:ADMIN_NAME = "Administrador"
$env:ADMIN_PASSWORD = "Reemplaza-por-una-clave-larga-2026!"
npm run create-admin
Remove-Item Env:ADMIN_USERNAME,Env:ADMIN_NAME,Env:ADMIN_PASSWORD
npm start
```

Sin `DATABASE_URL`, los datos persistentes de desarrollo se guardan en `data/fenix.sqlite`. La cuenta inicial se crea desde la terminal; no existe una contraseña predeterminada. Configura `DATABASE_PATH` para elegir otra ubicación SQLite.

Para producción, sirve la aplicación detrás de HTTPS y configura `NODE_ENV=production` para habilitar la cookie segura.

Configura `PORT` para cambiar el puerto y `DATABASE_PATH` para elegir otra ruta de base de datos. Para producción, sirve la aplicación detrás de HTTPS y configura `NODE_ENV=production` para habilitar la cookie segura.

## Funcionalidades

- Roles administrador y motorizado, con autorización verificada en cada endpoint.
- Administración de cuentas de motorizados, asignación/reasignación y seguimiento de pedidos.
- El dashboard administrativo muestra una tarjeta por motorizado con usuario, estado, fecha de alta y deuda pendiente; no expone contraseñas.
- Los dashboards, pedidos, formularios, filtros, listas, modales y navegación tienen transiciones y efectos 3D adaptables; respetan la preferencia del dispositivo por reducir movimiento.
- El administrador puede cambiar su propia contraseña y restablecer la de los motorizados; las contraseñas nuevas requieren mínimo 5 caracteres y validación de confirmación.
- La navegación principal se muestra en un menú lateral en pantallas grandes y se adapta a una barra desplazable en móviles, con animación 3D y respeto por la preferencia de movimiento reducido.
- El administrador puede cambiar su propia contraseña y restablecer la de los motorizados; las contraseñas nuevas requieren mínimo 5 caracteres y validación de confirmación.
- Los administradores pueden editar o eliminar pedidos, incluso entregados; al cambiar tarifa, motorizado o método de pago, los saldos se recalculan.
- Los motorizados consultan sus pedidos y el resumen diario/mensual; el saldo neto compara el 80% acumulado por Yape contra la deuda pendiente por efectivo. Solo administradores pueden registrar pedidos y abonos.
- Al entregar, se registra si el cliente pagó por Yape o en efectivo. Yape genera un acumulado de 80% que la empresa debe al motorizado; el efectivo suma el 20% de la tarifa al saldo pendiente que el motorizado debe a la empresa. En ambos casos la ganancia del motorizado es 80%. Los abonos parciales a la empresa los registra el administrador y reducen ese saldo.
- Pedidos con códigos correlativos mensuales (FX-01, FX-02...), fechas automáticas, tarifa en soles y estados Pendiente, En camino, Entregado y Cancelado. La numeración se reinicia cada mes, por lo que un código puede repetirse en meses distintos. La referencia y la descripción son opcionales.
- Filtros de búsqueda, fecha, estado y motorizado.
- Compartir detalles del pedido mediante WhatsApp; el usuario elige el chat y confirma el envío en WhatsApp.
- El mensaje de WhatsApp organiza compra/recojo y entrega con sus teléfonos y direcciones, comprobante (boleta/factura), tarifa, estado y detalles opcionales del pedido.
- Excel mensual con hojas `Pedidos` y `Resumen`; para motorizados, el servidor limita los datos a sus propios pedidos. Los meses se calculan usando la zona horaria `America/Lima`. Los pedidos cancelados se cuentan y no suman a la tarifa entregada.

## Migraciones y base de datos

Las migraciones versionadas de SQLite están en `migrations/` y las de PostgreSQL en `migrations/postgres/`. Se aplican automáticamente al iniciar el servidor o crear el administrador. Configurar `DATABASE_URL` selecciona PostgreSQL; de lo contrario, se usa SQLite.

Docker crea una base PostgreSQL nueva y no importa automáticamente los datos de un archivo SQLite existente.

## Respaldo de Neon y paso a producción

La base actual de FENIX está en PostgreSQL en Neon. Si solo cambia el dominio o el servidor web, configura `DATABASE_URL` en el nuevo servicio con la conexión a la misma base de Neon y habilita HTTPS y `COOKIE_SECURE=true`. Verifica esa conexión antes del primer arranque para que FENIX use las cuentas y pedidos existentes. El Blueprint de Render que aparece más abajo aprovisiona una base nueva para instalaciones vacías.

Antes del cambio de servidor, exporta la base desde una conexión **directa** de Neon. Necesitas `pg_dump` y `pg_restore` en el `PATH`, de una versión de PostgreSQL igual o posterior a la de la base de origen. En PowerShell, desde la carpeta del proyecto:

```powershell
$env:BACKUP_DATABASE_URL = Read-Host "Pega la URL directa de la base de Neon" -MaskInput
try {
  npm run backup:postgres
} finally {
  Remove-Item Env:BACKUP_DATABASE_URL
}
```

El comando genera un archivo fechado en `backups/` con el esquema y los datos, y comprueba que `pg_restore` pueda leer su catálogo. Guarda una copia en almacenamiento privado fuera del servidor web. La carpeta se excluye de Git y del contexto de Docker porque el respaldo contiene datos del sistema. La [guía de Neon sobre `pg_dump` y `pg_restore`](https://neon.com/docs/import/migrate-from-postgres) describe la conexión directa y el proceso de migración.

Si también cambias de proveedor o de base, restaura el archivo en una base PostgreSQL **vacía** antes de arrancar FENIX en el destino. Para una conexión PostgreSQL con TLS, puedes indicar el host y el usuario por separado y dejar que `pg_restore` solicite la contraseña:

```powershell
$env:PGHOST = "host-del-destino"
$env:PGUSER = "usuario-del-destino"
$env:PGSSLMODE = "require"
pg_restore --dbname fenix_delivery --password --single-transaction --no-owner --no-privileges .\backups\fenix-FECHA.dump
```

Usa el nombre real de la base y del archivo. Después de verificar las cuentas, los pedidos y los abonos en el destino, configura `DATABASE_URL` en producción con esa conexión. Para un traslado definitivo a otra base, toma el respaldo final después de detener los registros y cambios en la base anterior, así el archivo incluye las últimas operaciones.

## Despliegue en Render

El repositorio incluye `render.yaml` como Blueprint. Para desplegarlo:

1. Sube el proyecto a GitHub y abre [Render](https://dashboard.render.com/).
2. En **Blueprints**, selecciona **New Blueprint**, conecta el repositorio y acepta los recursos que Render detecte.
3. Render creará el servicio web `fenix-delivery` y la base PostgreSQL `fenix-postgres`.
4. Espera a que finalice el primer despliegue y abre el servicio para ver su URL HTTPS.

Después del despliegue, abre **Shell** en el servicio web y crea la cuenta administradora una sola vez:

```sh
export ADMIN_USERNAME="admin"
export ADMIN_NAME="Administrador"
export ADMIN_PASSWORD="Reemplaza-por-una-clave-larga"
npm run create-admin
```

La contraseña debe tener entre 12 y 128 caracteres. El usuario puede contener letras, números, puntos, guiones bajos o guiones, y debe tener entre 3 y 40 caracteres.

Variables configuradas por el Blueprint:

- `DATABASE_URL`: URL de la base PostgreSQL creada por Render.
- `NODE_ENV=production`
- `COOKIE_SECURE=true`
- `PORT`: lo asigna automáticamente Render.

## Marca

El logo oficial se sirve desde `public/fenix-logo.png` y aparece en el acceso y el encabezado del sistema.

## Verificación

```powershell
npm test
```
