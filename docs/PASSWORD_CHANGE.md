# Cambiar contraseña en varios dispositivos

En Preferencias, autoriza Google Drive y usa Cambiar contraseña. Se pide la contraseña actual y la nueva dos veces (12 a 1024 caracteres). La app sincroniza los datos, publica el nuevo acceso cifrado y solo después lo guarda localmente. La contraseña no se envía a Google: se publica únicamente la clave de datos envuelta con la nueva contraseña.

En cada otro dispositivo, bloquea la cartera, autoriza la misma cuenta de Google desde la pantalla de desbloqueo y escribe la nueva contraseña. La app prueba las versiones publicadas de esa misma cartera y clave. Verifica sus bloques locales antes de actualizar el acceso; conserva identificador de dispositivo, secuencia, movimientos y cola sin sincronizar. Después de adoptarlo, puede desbloquear sin conexión con la nueva contraseña.

La clave de recuperación no cambia y los datos no se vuelven a cifrar. Descarga un respaldo actualizado. Los respaldos antiguos y dispositivos que aún no adoptaron el cambio conservan su acceso anterior. Esto actualiza el acceso compartido, no revoca copias offline ni datos ya descargados. Drive conserva las versiones de acceso anteriores para no eliminar recuperaciones existentes.

Si no recuerdas la contraseña actual, sigue disponible Olvidé mi contraseña con la clave de recuperación. Autoriza Drive para publicar ese acceso al sincronizar; en otros dispositivos sigue el mismo procedimiento de adopción.

Pruebas: `node --test tests/unit/vault-crypto.test.ts`, `node scripts/password-access-browser-checks.cjs`, `npm run check`.
