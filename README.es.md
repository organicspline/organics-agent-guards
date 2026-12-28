<!-- README.md fab2197e203b -->

<img src="docs/logo.svg" width="96" alt="">

# Organics Agent Guards

[English](README.md) | [Deutsch](README.de.md) | Español

Cuatro pequeños hooks para Claude Code. Detienen al agente *antes* de que haga algo que no querrías y le dicen qué hacer en su lugar.

![Se le pide a Claude Code que clone un repositorio y el guard untrusted-code detiene el comando](docs/demo.png)

| Guard | Qué hace | Si falla el propio guard |
|---|---|---|
| **untrusted-code** | Detiene `git clone`, instalaciones de paquetes, `npx`, `curl ... \| bash` y similares hasta que se haya revisado el código fuente | deja pasar la llamada |
| **desktop-control** | Limita [Windows-MCP](https://github.com/CursorTouch/Windows-MCP) a mirar, hacer clic y escribir en los programas que permitiste | rechaza la llamada |
| **repo-freshness** | Avisa al agente al iniciar la sesión si tu rama está atrasada o ha divergido | no dice nada |
| **plain-dash** | Mantiene las rayas y otros guiones tipográficos fuera de los archivos que escribe el agente | deja pasar la llamada |

Solo Node.js, sin dependencias, sin telemetría. El único acceso a la red es `git fetch` a tu propio remoto.

## Lee esto primero

- **Esto no es un sandbox.** Los guards miran los comandos y detectan errores comunes. Un agente puede eludirlos, y un comando escrito con astucia también.
- **Por defecto, el agente confirma su propia revisión.** `untrusted-code` le dice que lea primero el código fuente, pero nada demuestra que lo haya hecho. Pon `"mode": "ask"` si quieres decidir tú cada vez.
- **Los cuatro guards quedan activados tras la instalación.** `plain-dash` en particular es cuestión de gustos. Puedes desactivar cada uno.

## Instalar

Necesitas Claude Code y Node.js 18 o posterior en tu `PATH`. En una sesión de Claude Code:

```text
/plugin marketplace add organicspline/organics-agent-guards
/plugin install agent-guards@organics
```

`organics` es el nombre de la lista de plugins de este repositorio. En tu shell, o para un agente que lo instale por ti, se hace así:

```text
claude plugin marketplace add organicspline/organics-agent-guards
claude plugin install agent-guards@organics
```

Reinicia Claude Code y luego ejecuta `/agent-guards:setup`. La skill examina tu equipo, propone ajustes y solo los escribe después de que hayas aceptado. También puedes escribir tú el archivo de configuración, mira más abajo.

**Actualizar:** `/plugin marketplace update organics`, luego `claude plugin update agent-guards@organics` en tu shell

**Quitar:** `/plugin uninstall agent-guards@organics` y `/plugin marketplace remove organics`. Pueden quedar algunos archivos que puedes borrar: tus ajustes `~/.claude/agent-guards.json`, su copia de seguridad `agent-guards.json.bak` y una copia sin usar en `~/.claude/plugins/cache/organics`.

<details>
<summary>Instalar a mano, o solo un guard</summary>

Revisa la carpeta `guards` y cópiala a un lugar de tu elección, por ejemplo `~/.claude/agent-guards`, y añade los hooks que quieras a `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|PowerShell",
        "hooks": [
          { "type": "command", "command": "node \"$HOME/.claude/agent-guards/untrusted-code.js\"", "timeout": 10 }
        ]
      }
    ]
  }
}
```

Los matchers de los demás guards están en [`hooks/hooks.json`](hooks/hooks.json). Para quitar un guard, borra su entrada. Si ya no queda ninguna entrada, borra también la carpeta.
</details>

## Uso

Después de la instalación, los guards funcionan solos. Cuando uno interviene, el agente ve el motivo y qué hacer en su lugar.

### Ejemplo

En una copia de este repositorio puedes ver qué responde un guard, sin Claude Code y sin ejecutar el comando del archivo:

```text
node guards/untrusted-code.js < examples/git-clone.json
```

En PowerShell: `Get-Content examples/git-clone.json | node guards/untrusted-code.js`

Con los ajustes por defecto, la respuesta contiene `"permissionDecision":"deny"` y el texto que recibe el agente. Con un comando inofensivo en el archivo, como `git status`, el guard no muestra nada.

### untrusted-code

```text
> git clone https://example.com/some/tool

[agent-guards: untrusted-code] This brings in code from outside the project (git clone).
Review it before it lands on this machine.
1. Read the source without running it: install scripts, hooks, .mcp.json, ...
2. Tell the user what you found. If anything looks risky, stop and let the user decide.
3. After the review, repeat it with the marker directly in front of the stopped command,
   also inside a longer line: env AGENT_GUARDS_REVIEWED=1 <command>
```

**Detiene:** `git clone`, `git submodule add`, `gh repo clone`, `gh extension install`, instalaciones por nombre con pip, pipx, uv, npm, pnpm, yarn, bun, cargo, gem y go, ejecutores de paquetes como `npx`, `uvx` y `pnpm dlx`, `claude plugin install`, `claude mcp add` y descargas que van directamente a un intérprete. También mira dentro de `bash -c "..."`, `$(...)`, subshells y heredocs que alimentan una shell.

**Deja pasar:** `npm install` y `pip install -r requirements.txt` para lo que tu proyecto ya declara, rutas locales, `npx` para herramientas de tu propio proyecto y comandos que solo aparecen como texto, por ejemplo en un mensaje de commit.

### desktop-control

Windows-MCP puede ejecutar comandos al margen de la propia shell del agente, por ejemplo con su herramienta PowerShell, el menú Inicio o Win+R. Este guard funciona con listas de permitidos: ninguna de las herramientas PowerShell, Process, Registry, FileSystem o Clipboard, solo programas que hayas incluido en la lista, solo atajos de teclado inofensivos, capturas de pantalla solo dentro del proyecto. También detecta el mismo servidor registrado con otro nombre. Sin Windows-MCP solo detiene herramientas de otros servidores MCP que parecen iguales, por ejemplo una llamada `PowerShell`. Añade ese servidor a `ignoreServers`.

Windows-MCP puede desactivar por sí mismo herramientas enteras con `--exclude-tools`. Usa las dos cosas.

### repo-freshness

```text
[agent-guards: repo-freshness] The repository app is 3 commit(s) behind origin/main.
Suggest "git pull --ff-only" before starting work, otherwise you work on an old state.
```

Ejecuta `git fetch` y nunca hace pull ni merge ni cambia archivos. El fetch puede retrasar el inicio hasta 8 segundos en una red lenta.

### plain-dash

Solo comprueba el texto que se está escribiendo, así que los guiones antiguos de un archivo no bloquean una edición. Detiene la raya, la semirraya, la barra horizontal (U+2015) y el signo menos (U+2212). Omite carpetas generadas, archivos de bloqueo de dependencias (lock files) y los tipos de archivo que no están en la lista `TEXT_FILES` de [`guards/plain-dash.js`](guards/plain-dash.js).

### Ajustes

`~/.claude/agent-guards.json`. Todas las entradas son opcionales:

```json
{
  "untrusted-code": { "mode": "ask", "scanCommand": "my-scanner <path>" },
  "desktop-control": {
    "apps": ["Notepad"],
    "projects": { "C:\\work\\poster": ["Paint"] },
    "ignoreServers": []
  },
  "repo-freshness": { "ignoreRepos": ["/path/to/repo"] },
  "plain-dash": { "enabled": false, "allowPaths": ["docs/typography"] }
}
```

| Ajuste | Significado |
|---|---|
| `enabled` | `false` desactiva un guard, funciona con los cuatro |
| `mode` | `"review"` (por defecto): el agente revisa y luego repite el comando con una marca. `"ask"`: Claude Code te pregunta. Si no hay pregunta, como en `claude -p`, la llamada se rechaza |
| `scanCommand` | tu escáner, que aparece en el mensaje: para el agente en modo `review`, para ti en modo `ask`. El guard no lo ejecuta |
| `apps`, `projects` | programas que el agente puede abrir o a los que puede cambiar, en todas partes o por carpeta de proyecto. Escribe el nombre tal como lo recibe Windows-MCP, por ejemplo `Notepad`, no `notepad.exe`. No distingue mayúsculas de minúsculas |
| `ignoreServers` | servidores MCP que se confunden por error con Windows-MCP |
| `ignoreRepos` | repositorios sin la comprobación de actualidad |
| `allowPaths` | partes de rutas donde se aceptan los guiones tipográficos |

Los ajustes dentro de una carpeta de proyecto se ignoran a propósito. De lo contrario, un repositorio clonado podría desactivar los guards.

**Comprueba tus ajustes:** pregunta a `/agent-guards:setup`, o ejecuta `node scripts/doctor.js` en una copia de este repositorio. Nombra los ajustes que no tienen efecto, por ejemplo por una errata, y prueba los guards de esa copia. Lo que Claude Code ha cargado de verdad lo muestra `/hooks` en una sesión.

## Límites

Esto es lo que los guards no detectan:

- **untrusted-code:** una descarga que primero se guarda y se inicia más tarde, comandos en variables, alias, scripts y `xargs`, texto que `echo` u otro programa pasa a una shell mediante un pipe, `case` dentro de un `$(...)` entre comillas, `$'...'` con una comilla escapada, gestores de paquetes del sistema (brew, apt, winget), imágenes de Docker, extensiones del editor, `git pull` y lo que hace una dependencia de tu propio proyecto. En el modo `review`, el agente puede poner la marca sin una revisión.
- **desktop-control:** hacer clic y escribir en una terminal que ya está abierta. Cierra las terminales y quédate ante la pantalla. Otros servidores de control del escritorio no están cubiertos.
- **plain-dash:** el texto escrito mediante comandos de shell y las respuestas del agente en el chat.
- **repo-freshness:** los cambios que llegan al remoto durante una sesión.
- **repo-freshness** también usa la configuración de Git del repositorio, como hace todo `git fetch`. No abras una carpeta cuyo directorio `.git` venga de otra persona.
- **Todos:** el agente puede editar el archivo de configuración si le dejas escribir ahí.
- **Traducciones:** un modelo de IA escribió los README en alemán y en español. Ningún hablante nativo los ha revisado todavía. Si hay diferencias, prevalece el texto en inglés.

### Probado con

Las pruebas automáticas se ejecutan con `node --test`. Usado en macOS y Windows en una versión privada anterior. Las pruebas automáticas de esta versión pasan en macOS, Windows y Linux. En macOS también se probaron en sesiones reales de Claude Code la instalación, la desinstalación, los cuatro guards y la pregunta de `"mode": "ask"`. El guard de escritorio se probó allí con un servidor de sustitución, no con el Windows-MCP real. Codex y otros agentes no son compatibles.

**Si escaneas este repositorio:** los escáneres basados en patrones lo señalan como peligroso, porque las pruebas y este README contienen los comandos que los guards detienen.

## Proyectos relacionados

- [cc-safety-net](https://github.com/kenryu42/cc-safety-net) detiene comandos destructivos, algo que estos guards no hacen
- [sigil](https://github.com/NOMARJ/sigil) y [golden-thread](https://github.com/shaven/golden-thread) escanean lo que está a punto de instalarse
- [attach-guard](https://github.com/attach-dev/attach-guard) puntúa los paquetes antes de la instalación

## Contribuir

Lo más útil son los issues con un comando que se detiene o se deja pasar por error. Este es un proyecto personal gratuito, sin promesa de soporte. Para problemas de seguridad, consulta [SECURITY.md](SECURITY.md).

## Licencia

[Apache-2.0](LICENSE). Sin afiliación con Anthropic ni Windows-MCP. Claude es una marca comercial de Anthropic.
