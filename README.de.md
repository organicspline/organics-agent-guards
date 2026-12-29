<!-- README.md 33e7caff4338 -->

<img src="docs/logo.svg" width="96" alt="">

# Organics Agent Guards

[English](README.md) | Deutsch | [Español](README.es.md)

Sieben kleine Hooks für Claude Code. Sie stoppen den Agenten, *bevor* er etwas tut, das du nicht willst, und sagen ihm, was er stattdessen tun soll.

![Claude Code soll ein Repository klonen, der Guard untrusted-code stoppt den Befehl](docs/demo.png)

| Guard | Was er tut | Wenn der Guard selbst ausfällt |
|---|---|---|
| **protected-places** | Hält den Agenten aus Netzlaufwerken, Servern und Ordnern heraus, die du einträgst. Aus, bis du etwas einträgst | lehnt den Aufruf ab, wenn du einen Ort eingetragen hast |
| **secret-files** | Stoppt Aufrufe, die dem Agenten den Inhalt von `.env`-Dateien, privaten Schlüsseln und gespeicherten Anmeldungen zeigen oder sie verschicken | lässt den Aufruf durch |
| **untrusted-code** | Stoppt `git clone`, Paketinstallationen, `npx`, `curl ... \| bash` und Ähnliches, bis die Quelle geprüft wurde | lässt den Aufruf durch |
| **desktop-control** | Beschränkt [Windows-MCP](https://github.com/CursorTouch/Windows-MCP) auf Ansehen, Klicken und Tippen in Programmen, die du erlaubt hast | lehnt den Aufruf ab |
| **work-copies** | Hält `git worktree add` in dem einen Ordner, den du gewählt hast. Aus, bis du einen wählst | lässt den Aufruf durch |
| **repo-freshness** | Sagt dem Agenten beim Start der Sitzung, wenn dein Branch zurückliegt oder abweicht | bleibt still |
| **plain-dash** | Hält Geviertstriche und andere typografische Striche aus Dateien heraus, die der Agent schreibt | lässt den Aufruf durch |

Reines Node.js, keine Abhängigkeiten, keine Telemetrie. Der einzige Netzzugriff ist `git fetch` zu deinem eigenen Remote.

## Lies das zuerst

- **Das ist keine Sandbox.** Die Guards sehen sich Befehle an und fangen häufige Fehler ab. Ein Agent kann sie umgehen, ein geschickt geschriebener Befehl auch.
- **In der Voreinstellung bestätigt der Agent seine eigene Prüfung.** `untrusted-code` sagt ihm, dass er zuerst die Quelle lesen soll, aber nichts beweist, dass er es getan hat. Setz `"mode": "ask"`, wenn du jedes Mal selbst entscheiden willst.
- **`protected-places` sperrt kein Netzlaufwerk ab.** Er liest, was der Agent aufruft. Er sieht nicht, was ein Skript oder ein Programm wie Blender von selbst öffnet, zum Beispiel verknüpfte Dateien auf einem Server. Darf der Agent etwas niemals erreichen, nimm ihm die Zugriffsrechte auf dem Server oder lass ihn unter einem Konto ohne diese Rechte laufen. Siehe [Grenzen](#grenzen).
- **Nach der Installation sind fünf Guards an.** `protected-places` und `work-copies` warten auf deine Einstellungen. Besonders `plain-dash` ist Geschmackssache. Du kannst jeden einzeln abschalten.

## Installieren

Du brauchst Claude Code und Node.js 18 oder neuer in deinem `PATH`. In einer Sitzung von Claude Code:

```text
/plugin marketplace add organicspline/organics-agent-guards
/plugin install agent-guards@organics
```

`organics` ist der Name der Plugin-Liste in diesem Repository. In deiner Shell, oder für einen Agenten, der es für dich installiert, geht dasselbe so:

```text
claude plugin marketplace add organicspline/organics-agent-guards
claude plugin install agent-guards@organics
```

Starte Claude Code neu und führ dann `/agent-guards:setup` aus. Der Skill sieht sich deinen Rechner an, schlägt Einstellungen vor und schreibt sie erst, wenn du zugestimmt hast. Du kannst die Einstellungsdatei auch selbst schreiben, siehe unten.

**Aktualisieren:** `/plugin marketplace update organics`, dann `claude plugin update agent-guards@organics` in deiner Shell

**Entfernen:** `/plugin uninstall agent-guards@organics` und `/plugin marketplace remove organics`. Einige Dateien können zurückbleiben, die du löschen kannst: deine Einstellungen `~/.claude/agent-guards.json`, ihre Sicherung `agent-guards.json.bak` und eine unbenutzte Kopie in `~/.claude/plugins/cache/organics`.

<details>
<summary>Von Hand installieren, oder nur einen Guard</summary>

Prüf den Ordner `guards` und kopier ihn an einen Ort deiner Wahl, zum Beispiel `~/.claude/agent-guards`. Trag dann die Hooks, die du willst, in `~/.claude/settings.json` ein:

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

Die Matcher der anderen Guards stehen in [`hooks/hooks.json`](hooks/hooks.json). Um einen Guard zu entfernen, löschst du seinen Eintrag. Ist kein Eintrag mehr da, lösch auch den Ordner.
</details>

## Benutzen

Nach der Installation arbeiten die Guards von selbst. Greift einer ein, sieht der Agent den Grund und was er stattdessen tun soll.

### Beispiel

In einer Kopie dieses Repositorys kannst du sehen, was ein Guard antwortet, ohne Claude Code und ohne den Befehl in der Datei auszuführen:

```text
node guards/untrusted-code.js < examples/git-clone.json
```

In PowerShell: `Get-Content examples/git-clone.json | node guards/untrusted-code.js`

Mit den Voreinstellungen enthält die Antwort `"permissionDecision":"deny"` und den Text, den der Agent bekommt. Steht ein harmloser Befehl in der Datei, etwa `git status`, gibt der Guard nichts aus.

### protected-places

```text
> ls "R:/clients"

[agent-guards: protected-places] The user protected R:\. This call names it.
Do not look for another way in, for example through a script, another program or another spelling of the path.
Tell the user what you need from there. They can copy it to another folder or do the step themselves.
```

Du trägst Laufwerke (`R:\`), Server (`\\nas\projects` oder nur `\\nas`) und Ordner (`/Volumes/Projects`, `~/Private`) ein. Jeder Ort bekommt einen Modus:

| Modus | Bedeutung |
|---|---|
| `block` (Voreinstellung) | Der Agent kommt nicht hinein, weder mit seinen Dateiwerkzeugen noch mit einem Befehl, der den Ort nennt |
| `read-only` | Auflisten, Lesen, Suchen und Herauskopieren geht. Alles andere wird gestoppt, auch Programme, die der Guard nicht als reine Leser kennt |
| `ask` | Claude Code fragt dich jedes Mal. Ohne Rückfrage, wie bei `claude -p`, wird der Aufruf abgelehnt |

Ein Netzlaufwerk hat meist zwei Namen, das Laufwerk oder den Einhängepunkt und den Serverpfad. **Trag beide ein.** Der Guard folgt `cd`, Variablen, Platzhaltern, Verknüpfungen und den verschiedenen Schreibweisen unter Windows, macOS und Linux. Ein Ort im Text einer Commit-Nachricht ist in Ordnung.

Ist die Einstellungsdatei kaputt und nennt sie diesen Guard, fragt dich jeder Aufruf, bis die Datei repariert ist. **Lies die [Grenzen](#grenzen), bevor du dich darauf verlässt.**

### secret-files

**Stoppt:** das Lesen von `.env` und `.env.*`, privaten Schlüsseln (`.key`, `.pem`, `.p12`, `id_rsa` und Ähnliche), `.netrc`, `.pypirc`, `.git-credentials`, `credentials.json`, `.envrc`, `*.tfvars`, `*.tfstate`, `secrets.yaml` und den Anmeldungen von AWS, Docker, kubectl, GitHub und npm in deinem Benutzerordner, mit den Dateiwerkzeugen oder mit Befehlen wie `cat`, `Get-Content`, `grep`, `findstr`, `git show` oder `python -c`. Auch das Hochladen mit `curl`, `scp`, `rsync` und Ähnlichem.

**Lässt durch:** so eine Datei zu benutzen, ohne sie zu zeigen, zum Beispiel `source .env`, `node --env-file=.env`, `ssh -i key`, eine Zeile anzuhängen, `grep -q '^NAME=' .env` und nur die Namen aufzulisten mit `grep -o '^[A-Z_]*=' .env`. Beispieldateien wie `.env.example` und öffentliche Schlüssel gehen auch.

### work-copies

Mit einem `folder` in den Einstellungen geht `git worktree add` nur noch dort und in temporären Ordnern, damit sich keine Kopien neben dem Projekt ansammeln.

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

**Stoppt:** `git clone`, `git submodule add`, `gh repo clone`, `gh extension install`, Installationen nach Namen mit pip, pipx, uv, npm, pnpm, yarn, bun, cargo, gem und go, Paket-Starter wie `npx`, `uvx` und `pnpm dlx`, `claude plugin install`, `claude mcp add` und Downloads, die direkt in einen Interpreter gehen. Er sieht auch in `bash -c "..."`, `cmd /c`, `Start-Process`, `$(...)`, Subshells, PowerShell-Blöcken und Heredocs nach, die eine Shell füttern.

**Lässt durch:** `npm install` und `pip install -r requirements.txt` für das, was dein Projekt schon angibt, lokale Pfade, `npx` für Werkzeuge deines eigenen Projekts und Befehle, die nur als Text vorkommen, etwa in einer Commit-Nachricht.

### desktop-control

Windows-MCP kann neben der eigenen Shell des Agenten Befehle ausführen, zum Beispiel über sein PowerShell-Werkzeug, das Startmenü oder Win+R. Dieser Guard arbeitet mit Erlaubnislisten: keines der Werkzeuge PowerShell, Process, Registry, FileSystem oder Clipboard, nur Programme, die du aufgelistet hast, nur harmlose Tastenkürzel, Screenshots nur innerhalb des Projekts. Er erkennt denselben Server auch, wenn er unter einem anderen Namen eingetragen ist. Ohne Windows-MCP stoppt er nur Werkzeuge anderer MCP-Server, die genauso aussehen, zum Beispiel eines namens `PowerShell`. Trag so einen Server unter `ignoreServers` ein.

Windows-MCP kann mit `--exclude-tools` selbst ganze Werkzeuge abschalten. Nutze beides.

### repo-freshness

```text
[agent-guards: repo-freshness] The repository app is 3 commit(s) behind origin/main.
Suggest "git pull --ff-only" before starting work, otherwise you work on an old state.
```

Er führt `git fetch` aus und macht nie einen Pull oder Merge und ändert nie Dateien. Der Fetch kann den Start in einem langsamen Netz um bis zu 8 Sekunden verzögern.

### plain-dash

Prüft nur den Text, der gerade geschrieben wird. Alte Striche in einer Datei blockieren eine Änderung also nicht. Er stoppt den Geviertstrich, den Halbgeviertstrich, den waagerechten Balken (U+2015) und das Minuszeichen (U+2212). Er überspringt generierte Ordner, Lock-Dateien und Dateitypen, die nicht in der Liste `TEXT_FILES` in [`guards/plain-dash.js`](guards/plain-dash.js) stehen.

### Einstellungen

`~/.claude/agent-guards.json`. Alle Einträge sind freiwillig:

```json
{
  "protected-places": {
    "mode": "block",
    "places": ["R:\\", "\\\\nas\\projects", { "path": "/Volumes/Archive", "mode": "read-only" }]
  },
  "secret-files": { "files": ["*.kdbx"], "allowPaths": ["tests/fixtures"] },
  "work-copies": { "folder": "~/worktrees" },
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

| Einstellung | Bedeutung |
|---|---|
| `enabled` | `false` schaltet einen Guard ab, geht bei allen sieben |
| `places` | was `protected-places` schützt: vollständige Pfade oder `{ "path": ..., "mode": ... }`. In JSON steht jeder Backslash doppelt |
| `mode` von `protected-places` | `"block"` (Voreinstellung), `"read-only"` oder `"ask"`, für alle Orte ohne eigenen Modus |
| `mode` von `secret-files`, `work-copies` | `"block"` (Voreinstellung) oder `"ask"` |
| `files` | weitere geheime Dateien nach Name oder Pfad, `*` ist erlaubt |
| `folder` | der eine Ordner für Arbeitskopien |
| `mode` von `untrusted-code` | `"review"` (Voreinstellung): Der Agent prüft und wiederholt den Befehl dann mit einer Markierung. `"ask"`: Claude Code fragt dich. Ohne Rückfrage, wie bei `claude -p`, wird der Aufruf abgelehnt |
| `scanCommand` | dein Scanner, steht in der Meldung, bei `review` für den Agenten, bei `ask` für dich. Der Guard führt ihn nicht aus |
| `apps`, `projects` | Programme, die der Agent öffnen oder zu denen er wechseln darf, überall oder je Projektordner. Schreib den Namen so, wie Windows-MCP ihn bekommt, zum Beispiel `Notepad`, nicht `notepad.exe`. Groß- und Kleinschreibung ist egal |
| `ignoreServers` | MCP-Server, die fälschlich für Windows-MCP gehalten werden |
| `ignoreRepos` | Repositorys ohne die Prüfung auf Aktualität |
| `allowPaths` | Teile von Pfaden, die `plain-dash` oder `secret-files` in Ruhe lässt |

Einstellungen in einem Projektordner werden absichtlich ignoriert. Sonst könnte ein geklontes Repository die Guards abschalten.

**Prüf deine Einstellungen:** Frag `/agent-guards:setup`, oder führ `node scripts/doctor.js` in einer Kopie dieses Repositorys aus. Das nennt Einstellungen ohne Wirkung, zum Beispiel nach einem Tippfehler, und testet die Guards in dieser Kopie. Was Claude Code wirklich geladen hat, zeigt `/hooks` in einer Sitzung.

## Grenzen

### protected-places ist kein Schloss

Der Guard liest den Aufruf des Agenten. Was passiert, nachdem ein Programm gestartet ist, sieht er nicht. Auf diesen Wegen kommt man deshalb weiter an einen geschützten Ort:

- **Programme, die von selbst Dateien öffnen:** eine Datei aus Blender, After Effects oder Office mit Verknüpfungen zum Server, ein Skript, in dem der Pfad steht, ein Build-Werkzeug mit einer Konfigurationsdatei, ein MCP-Server, der im Aufruf keinen Pfad bekommt.
- **Zusammengesetzte Pfade:** Texte, die in einem Skript verbunden oder kodiert werden, ein Pfad, der aus einer Datei gelesen wird.
- **Andere Wege zu denselben Daten:** ein anderer Laufwerksbuchstabe, Einhängepunkt, Rechnername oder eine IP-Adresse, die du nicht eingetragen hast (ein Kurzname wie `nas`, wenn du `nas.example.lan` eingetragen hast), kurze 8.3-Namen, `ssh`, `ftp://` oder `rsync://` auf den Server, ein Platzhalter, der durch eine Verknüpfung läuft, Suchindizes wie Spotlight.
- **Nur Namen:** `echo R:/ordner/*` kann weiterhin Dateinamen auflisten.
- **Was vorher eingerichtet wurde:** Aliase der Shell, Funktionen in deinem Profil, ein Programm, das schon läuft.

An Orten mit `read-only` stoppt der Guard manchmal zu viel. In PowerShell zählt eine Variable, die einmal Dateien von dort enthielt, bis zum Ende des Befehls als Teil des Ortes, auch wenn sie danach einen anderen Wert bekommt. Kopieren von dort über eine Variable stoppt er in vielen Schreibweisen. Meist hilft ein anderer Variablenname oder der volle Pfad statt der Variablen.

Was wirklich schützt: Zugriffsrechte auf dem Server, ein eigenes Konto für den Agenten ohne diese Rechte, ein Laufwerk, das nicht verbunden ist, während der Agent arbeitet, und eine Sicherung. Nimm diesen Guard als zweite Schicht gegen Versehen. Ein Agent, der die Guards für dich einrichtet, muss dir das sagen, bevor du auswählst. Der Setup-Skill ist so geschrieben.

### Die anderen Guards

- **secret-files:** eine rekursive Suche wie `grep -r` über einen Ordner, in dem auch so eine Datei liegt, die Datei erst kopieren und dann die Kopie lesen, Archive, `printenv`, Editoren, Befehle innerhalb von `su -c` oder eines Containers, Variablen, die schon geladen sind, Programme, die ihre Einstellungen ausgeben, `copy .env con` und `for /f` in cmd und MCP-Werkzeuge. Das Ändern von `.env` über einen Shell-Befehl wird nicht gestoppt. Er kennt nur übliche Namen, trag deine eigenen unter `files` ein.
- **work-copies:** gewöhnliche Kopien und Klone, Ziele, die nur aus einer Variable bestehen, und Arbeitskopien, die Claude Code selbst anlegt.
- **untrusted-code:** einen Download, der erst gespeichert und später gestartet wird, Befehle und Downloads in Variablen, Aliasen, Skripten und `xargs`, Text, den `echo` oder ein anderes Programm per Pipe in eine Shell gibt, `case` in einem `$(...)` in Anführungszeichen, Paketmanager des Systems (brew, apt, winget), `Install-Module` in PowerShell, Docker-Images, Editor-Erweiterungen, `git pull` und was eine Abhängigkeit deines eigenen Projekts tut. Im Modus `review` kann der Agent die Markierung ohne Prüfung setzen.
- **desktop-control:** Klicken und Tippen in ein Terminal, das schon offen ist. Schließ Terminals und bleib am Bildschirm. Andere Server zur Desktop-Steuerung sind nicht abgedeckt.
- **plain-dash:** Text, der über Shell-Befehle geschrieben wird, und die Chat-Antworten des Agenten.
- **repo-freshness:** Änderungen, die während einer Sitzung auf dem Remote ankommen.
- **repo-freshness** benutzt außerdem die Git-Einstellungen des Repositorys, wie jedes `git fetch`. Öffne keinen Ordner, dessen `.git`-Verzeichnis von jemand anderem stammt.
- **Alle:** Der Agent kann die Einstellungsdatei ändern, wenn du ihn dort schreiben lässt. Du kannst `~/.claude/agent-guards.json` als Ort mit `read-only` eintragen, dann änderst du sie von Hand. Guards, die Shell-Befehle lesen, lehnen einen Befehl ab, der zu lang zum Prüfen ist. Claude Code selbst überspringt jeden Guard, der länger als 10 Sekunden braucht.
- **Übersetzungen:** Ein KI-Modell hat die deutsche und die spanische README geschrieben. Beide hat noch kein Muttersprachler geprüft. Weichen sie ab, gilt der englische Text.

### Getestet mit

Automatische Tests laufen mit `node --test`. In einer früheren, privaten Version auf macOS und Windows benutzt. Die automatischen Tests dieser Version laufen auf macOS, Windows und Linux fehlerfrei durch. Auf macOS wurden Installation, Entfernen, die ersten vier Guards und die Rückfrage bei `"mode": "ask"` auch in echten Sitzungen von Claude Code ausprobiert. Der Desktop-Guard lief dabei gegen einen Ersatzserver, nicht gegen das echte Windows-MCP. `protected-places` und `secret-files` wurden in echten Sitzungen auf macOS mit lokalen Ordnern ausprobiert. Unter Windows 11 mit PowerShell 5.1 liefen `protected-places`, `secret-files` und `untrusted-code` in echten Sitzungen mit einem verbundenen Netzlaufwerk, das auf denselben Rechner zeigte, nicht auf einen eigenen Server. PowerShell 7 und `"mode": "ask"` unter Windows wurden nicht ausprobiert. Die Guards haben außerdem rund 80.000 Befehle aus früheren Sitzungen beurteilt, um Fehlalarme zu finden, davon kamen aber nur rund 250 aus PowerShell. Codex und andere Agenten werden nicht unterstützt.

**Wenn du dieses Repository scannst:** Scanner, die nach Mustern suchen, melden es als gefährlich, weil die Tests und diese README die Befehle enthalten, die die Guards stoppen.

## Verwandte Projekte

- [cc-safety-net](https://github.com/kenryu42/cc-safety-net) stoppt zerstörerische Befehle, was diese Guards nur an geschützten Orten tun
- [sigil](https://github.com/NOMARJ/sigil) und [golden-thread](https://github.com/shaven/golden-thread) scannen, was gleich installiert werden soll
- [attach-guard](https://github.com/attach-dev/attach-guard) bewertet Pakete vor der Installation mit Punkten

## Mitmachen

Am nützlichsten sind Issues mit einem Befehl, der fälschlich gestoppt oder fälschlich durchgelassen wird. Das ist ein kostenloses Nebenprojekt ohne Zusage von Support. Für Sicherheitsprobleme siehe [SECURITY.md](SECURITY.md).

## Lizenz

[Apache-2.0](LICENSE). Nicht mit Anthropic oder Windows-MCP verbunden. Claude ist eine Marke von Anthropic.
