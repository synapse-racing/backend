# Despliegue con MongoDB y SQLite

MongoDB usa un replica set para guardar checkpoints, métricas y resúmenes en una transacción. SQLite guarda las cuentas y las sesiones de autenticación en el servidor principal.

## Traspaso de autenticación de MongoDB a SQLite

1. Haz un respaldo verificable de MongoDB y detén la API anterior y el multijugador antes del traspaso. Conserva los mismos secretos JWT para mantener las sesiones activas.
2. Configura `AUTH_SQLITE_PATH=/home/container/data/auth.sqlite` en el servidor principal de Pterodactyl. En Docker Compose el archivo está en un volumen en `/app/data`. Usa un archivo dedicado y una sola instancia escritora de la API.
3. En modo distribuido, usa un `AUTH_INTERNAL_SECRET` aleatorio de al menos 32 caracteres, distinto de los secretos JWT, e idéntico en ambos backends. Solo en multijugador define `AUTH_CORE_URL` con el origen HTTPS que enruta `/api/` al servidor principal. Conserva `REDIS_URL` en ambos.
4. Sincroniza el esquema de MongoDB con `prisma db push` contra el destino ya verificado e inicia primero el servidor principal. La importación inicial conserva los IDs y hashes, copia las sesiones vigentes y guarda las apariencias en `vehicle_profiles`. SQLite registra la importación en una transacción. Un reinicio reutiliza el archivo y no revive sesiones cerradas.
5. Comprueba login, garaje y entrenamientos con una cuenta migrada. Inicia multijugador y comprueba el ingreso y cierre de una sesión. Hasta validar el corte, mantén la ventana de mantenimiento. Respalda también SQLite con una copia consistente o con la API de respaldo de SQLite, guardada con los mismos controles de acceso que MongoDB.

Las colecciones MongoDB `users` y `refresh_sessions` sirven como origen de migración y respaldo temporal. Tras verificar el corte y el respaldo, el operador puede retirar esos documentos antiguos en una ventana controlada. Conserva `vehicle_profiles` y las colecciones de entrenamiento. Si debes volver a la versión anterior tras reabrir las escrituras, recupera o reconcilia también las cuentas nuevas y los cambios en el garaje; los datos de origen representan el estado anterior al corte.

## Variables

Usa `.env.example` como plantilla única: cópiala a `.env` (Pterodactyl) o pásla a Compose con `--env-file .env`. Define `DATABASE_URL`, secretos JWT distintos, el origen del frontend y, en modo distribuido, `REDIS_URL` en cada servicio. No guardes credenciales en Git.

```text
DATABASE_URL=mongodb://USER:PASSWORD@mongo.example.com:27017/synapse?authSource=admin&replicaSet=rs0&directConnection=true
```

Codifica usuario y clave como componentes URI. Ajusta `authSource` a la base donde se creo el usuario. Para produccion el usuario de la aplicacion necesita acceso a la base de Synapse y permiso para crear sus indices; no necesita administrar el replica set. `directConnection=true` sirve para un unico miembro detras de la asignacion de puertos de Pterodactyl. No ofrece conmutacion automatica entre nodos.

## Docker Compose

`compose.yaml` incluye un replica set de desarrollo sin autenticacion, publicado solo en localhost. No expongas ese servicio de desarrollo a Internet. `compose.prod.yaml` usa tu MongoDB externo y publica solo el frontend. `compose.dist.yaml` despliega el modo distribuido: Mongo local, Redis y los servicios `core-api` (:3001) y `multiplayer` (:3002).

```bash
docker compose --env-file .env -f compose.prod.yaml config
docker compose --env-file .env -f compose.prod.yaml up -d --build --wait
```

El entrypoint ejecuta `prisma db push --skip-generate`, sin `--accept-data-loss` ni reinicios de base. Si falla la preparacion de indices, no inicia la API. El servicio multiplayer no ejecuta migraciones: las salas viven en memoria. Cambios destructivos futuros requieren un procedimiento especifico revisado por separado.

### Modo distribuido

Con `compose.dist.yaml` ambos servicios comparten Mongo, Redis y los secretos JWT. Configura el proxy inverso del host para enrutar `/api/*` hacia `core-api` y `/socket.io/*` hacia `multiplayer`; compose publica ambos puertos solo en 127.0.0.1. `REDIS_URL` ya apunta al Redis del compose; sin el bus, los eventos entre servicios (como expulsar autos al cerrar sesion) no se propagan entre procesos.

## Pterodactyl (una app por servidor)

Importa `deploy/pterodactyl/egg-synapse-mongodb.json`. Copia `start-pterodactyl.sh` a `/home/container/start-pterodactyl.sh`, sube el codigo completo (sin `node_modules` ni `dist`) y configura `.env`. El script instala dependencias, genera Prisma, compila la app y sus libs, prepara los indices y la inicia.

El egg expone la variable de panel `SYNAPSE_APP` para elegir el servicio; no hace falta duplicar repos ni tocar el script:

| Servidor | `SYNAPSE_APP` | Variables imprescindibles | Notas |
|---|---|---|---|
| Backend unico | `api` (por defecto) | `DATABASE_URL`, secretos JWT, `FRONTEND_URL` | Monolito completo. La opcion mas simple. |
| REST | `core-api` | Las mismas + `REDIS_URL` si hay servidor de salas | Aplica el esquema al arrancar. Expone `/api/*`. |
| Salas | `multiplayer` | Las mismas + `REDIS_URL` si hay servidor REST | No aplica esquema. Expone `/socket.io`. |

Reglas del despliegue distribuido:

- Los servidores comparten la misma `DATABASE_URL` y exactamente los mismos secretos JWT. El de `multiplayer` necesita Mongo porque lee genomas de entrenamientos.
- `PORT` lo asigna el panel (`SERVER_PORT`); no lo fijes en `.env`.
- Define el mismo `REDIS_URL` en `core-api` y `multiplayer`. Sin Redis, cerrar sesion no expulsa los autos del jugador de las salas abiertas.
- El servidor del frontend sirve el build con la imagen Nginx del repo `synapse-frontend`. Su plantilla sustituye `CORE_API_UPSTREAM` y `MULTIPLAYER_UPSTREAM` al arrancar el contenedor: define en ese servidor el `IP:PUERTO` del servicio REST y del de salas. No hace falta reconstruir la imagen al cambiar de hosts.
- Si ese servidor no usa la imagen del repo, su proxy debe enrutar `/api/*` al REST y `/socket.io/*` al de salas, con upgrade de WebSocket:

```nginx
location /api/ {
  proxy_pass http://IP_CORE_API:PUERTO_CORE_API;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Host $host;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_set_header X-Forwarded-Proto $scheme;
}

location /socket.io/ {
  proxy_pass http://IP_MULTIPLAYER:PUERTO_MULTIPLAYER;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Host $host;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

En producción, el proxy público debe tener un certificado TLS y enrutar directamente `/api/` y `/socket.io/` a sus servicios desde el bloque HTTPS. Si el proxy y Pterodactyl están en máquinas distintas, conecta sus servicios por una red privada o cifra también ese tramo. Limita el acceso a los puertos internos al proxy. En cada backend, configura `NODE_ENV=production`, `FRONTEND_URL=https://juego.ejemplo.com` sin barra final y `TRUST_PROXY` con la IP del proxy **tal como la ve el servicio** (puede ser la IP del puente Docker). El proxy que termina TLS debe sobrescribir `X-Forwarded-Proto`, `X-Forwarded-For` y `X-Forwarded-Host`; no reenvíes valores enviados por el cliente. El frontend se construye con `VITE_API_URL=/api`. En Compose, el proxy del host puede apuntar al puerto local 3000 del monolito o a 3001/3002 de los servicios separados; la raíz `/` va al frontend.

Los dos servicios deben compartir las claves JWT, pero la clave de acceso y la de renovación deben ser distintas entre sí. Sustituye ambas claves de ejemplo por valores aleatorios. Si estaban publicadas o reutilizadas desde una conversación, rótalas en ambos servicios a la vez; al hacerlo, los jugadores deben volver a iniciar sesión.

Para redesplegar, sube solo el codigo actualizado y reinicia el servidor: el script reinstala, recompila y vuelve a preparar los indices. Conserva siempre tu `.env` privado. Para habilitar el replica set del MongoDB consulta [PTERODACTYL-MONGODB.md](deploy/pterodactyl/PTERODACTYL-MONGODB.md). No ejecutes el backend nuevo contra un MongoDB standalone.

## Documentación Swagger

Swagger está disponible en /api/docs y su esquema JSON en /api/docs-json. Por defecto se deshabilita en producción. Para habilitarlo explícitamente, cambia SWAGGER_ENABLED=true en tu `.env` y reinicia el backend. Para desactivarlo, usa false. Solo se aceptan true y false. La plantilla lo trae desactivado para no exponer la documentación accidentalmente en producción.

Configura `NODE_ENV=production` en Pterodactyl. Las variables configuradas en el panel tienen prioridad sobre `.env`: evita valores contradictorios. Abre Swagger por el dominio HTTPS para que sus solicitudes autenticadas funcionen.

## Verificacion y recuperacion

Comprueba `/api/health/ready`, registro, login, guardado y recuperacion de una generacion. Las pruebas e2e usan una base temporal local y nunca tu servidor externo. Conserva el servidor y los datos SQLite anteriores hasta aprobar el cambio; volver al codigo previo permite seguir usando esa base.

Realiza backups con `mongodump` y comprueba la restauracion con `mongorestore` en una base aparte. Para respaldos consistentes con escrituras concurrentes usa el procedimiento de backup del replica set y su oplog. Un replica set de un nodo permite transacciones, pero no aporta redundancia. Termina TLS en el proxy del frontend y protege la conexion a MongoDB con TLS o una red privada segun tu infraestructura.

## Evitar copias anidadas al subir un ZIP

Descarga la rama `migration/mongodb`, no `main`. Extrae el ZIP y sube el contenido de la carpeta del proyecto directamente a `/home/container`:

```text
/home/container/
  .env
  package.json
  pnpm-lock.yaml
  pnpm-workspace.yaml
  tsconfig.json
  start-pterodactyl.sh
  apps/
  libs/
  prisma/schema.prisma
```

No mezcles `apps/` o `libs/` de una version con `prisma/` de otra. El schema activo debe indicar `provider = "mongodb"`. No subas `node_modules`, `dist` ni archivos `.tsbuildinfo` del equipo local; se generan en el servidor. Conserva tu `.env` privado.

Un error de compilacion que menciona `synapse-backend-main/src/...`, combinado con `$runCommandRaw` inexistente o `bestGenome: null` incompatible, indica que se estan mezclando fuentes y un cliente Prisma relacional. La compilacion ahora incluye solo el directorio raiz `src/`, y el arranque comprueba el schema antes de instalar o generar Prisma. Esto detecta una subida incompleta; no reemplaza los archivos del despliegue automaticamente.

## Despliegue gratuito (Vercel + Render + MongoDB Atlas)

Para mostrar el proyecto sin costo (por ejemplo, en un CV), la arquitectura de 4 servidores de Pterodactyl se simplifica a 2 servicios gratuitos y 1 base gratuita, ejecutando el monolito `apps/api` (incluye REST y Socket.IO en el mismo proceso, por lo que no hace falta Redis ni los secretos de comunicación interna):

1. **MongoDB Atlas M0 (gratis, replica set incluido)**
   - Crea un clúster M0 Free y un usuario de base de datos.
   - En *Network Access*, permite `0.0.0.0/0` para que Render Free pueda conectarse.
   - Copia la URI `mongodb+srv://...` e incluye el nombre de la base explícitamente (por ejemplo `/synapse`), ya que `validateEnvironment` lo exige.

2. **Backend en Render Free (`render.yaml`)**
   - Conecta el repositorio `synapse-backend` en Render como *Blueprint* (detecta `render.yaml` automáticamente) o como *Web Service* con Docker usando `./Dockerfile`.
   - `render.yaml` despliega el monolito `apps/api`, genera `JWT_ACCESS_SECRET` y `JWT_REFRESH_SECRET`, configura `AUTH_SQLITE_PATH=/app/data/auth.sqlite`, `TRUST_PROXY` para rangos privados de proxy y el healthcheck en `/api/health/ready`.
   - Completa manualmente `DATABASE_URL` (URI de Atlas) y `FRONTEND_URL` (origen HTTPS exacto de Vercel, sin barra final).
   - No configures `REDIS_URL`, `AUTH_INTERNAL_SECRET` ni `AUTH_CORE_URL`.

3. **Frontend en Vercel Hobby (`synapse-frontend/vercel.json`)**
   - Importa el repositorio `synapse-frontend` en Vercel.
   - En `vercel.json`, reemplaza `REPLACE-WITH-YOUR-BACKEND.onrender.com` por el dominio real de tu servicio en Render.
   - Configura las variables de entorno en Vercel:
     - `VITE_API_URL=/api` (pasa por el rewrite de Vercel para que la cookie `HttpOnly` con `SameSite=Lax` sea same-origin).
     - `VITE_WS_URL=https://<tu-servicio>.onrender.com` (Vercel no hace proxy de WebSockets; Socket.IO se conecta directo a Render usando el token JWT).
   - Tras obtener la URL final de Vercel, asegúrate de que coincida con `FRONTEND_URL` en Render.

4. **Limitaciones del plan gratuito**
   - **Arranque en frío:** Render Free suspende el servicio tras ~15 minutos sin tráfico; la primera petición puede tardar entre 30 y 50 segundos en despertar.
   - **Disco efímero en Render Free:** El archivo `/app/data/auth.sqlite` se reinicia cuando el servicio se suspende o se redespliega, por lo que las cuentas y sesiones locales se pierden. El modo invitado (guardado en IndexedDB del navegador) siempre funciona, y los datos de entrenamiento/garaje viven en MongoDB Atlas. Si necesitas cuentas persistentes y disponibilidad 24/7 sin pagar, puedes usar un disco persistente en Render o un VPS gratuito (por ejemplo, Oracle Cloud Always Free) con `compose.prod.yaml`.
