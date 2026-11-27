# Archivo histórico

sqlite-migrations/ conserva las migraciones de la antigua versión SQLite. No forman parte del esquema actual ni deben ejecutarse contra MongoDB.

El esquema de MongoDB se define en prisma/schema.prisma. La autenticación usa una base SQLite independiente, con su esquema vigente en libs/database/src/auth-storage.ts. Prisma Client se genera con pnpm prisma:generate; db push sincroniza el esquema y los índices con un destino MongoDB conocido. Consulta README.md y DEPLOYMENT.md.

Las bases SQLite locales se conservan como datos del usuario; este archivo no autoriza eliminarlas.
