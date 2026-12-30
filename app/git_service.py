"""Bounded, bare Git access. Remote URLs never contain credentials."""
import os
from datetime import datetime, timezone
from pathlib import Path
import re
import selectors
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager


GIT_OPTIONS = [
    "-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never",
    "-c", "protocol.https.allow=always", "-c", "http.followRedirects=false",
    "-c", "credential.helper=", "-c", "credential.interactive=false",
    "-c", "http.sslVerify=true", "-c", "gc.auto=0", "-c", "maintenance.auto=false",
]
MAX_OUTPUT = 8 * 1024 * 1024
PROCESS_TIMEOUT = 120
_PROCESSES = threading.BoundedSemaphore(4)
_LOCKS_GUARD = threading.Lock()
_LOCKS: dict[tuple[Path, str], threading.Lock] = {}


class GitError(Exception):
    """Safe error: never expose Git stderr, remote addresses or credentials."""


class BusyError(GitError):
    """The repository or the bounded process pool is busy."""


class GitService:
    def __init__(self, repos_dir: Path, token: str = ""):
        self.repos_dir = Path(repos_dir).resolve()
        self._token = token

    def _path(self, project_id: int) -> Path:
        if type(project_id) is not int or project_id <= 0:
            raise ValueError("Identificador no válido")
        return self.repos_dir / f"{project_id}.git"

    @contextmanager
    def _locked(self, project_id: int, kind: str = "read"):
        path = self._path(project_id)
        with _LOCKS_GUARD:
            lock = _LOCKS.setdefault((path, kind), threading.Lock())
        if not lock.acquire(blocking=False):
            raise BusyError("Repositorio ocupado")
        try:
            if path.is_symlink():
                raise GitError("Repositorio Git no válido")
            yield path
        except OSError:
            raise GitError("No se pudo completar la operación Git") from None
        finally:
            lock.release()

    def _run(self, path: Path, *args: str, auth: bool = False) -> bytes:
        if not _PROCESSES.acquire(blocking=False):
            raise BusyError("Servicio Git ocupado")
        try:
            with tempfile.TemporaryDirectory(prefix="project-viewer-git-") as scratch:
                env = {"PATH": os.defpath, "HOME": scratch, "XDG_CONFIG_HOME": scratch,
                       "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
                       "GIT_TERMINAL_PROMPT": "0", "GIT_ATTR_NOSYSTEM": "1",
                       "GIT_OPTIONAL_LOCKS": "0", "LC_ALL": "C.UTF-8"}
                if auth and self._token:
                    askpass = Path(scratch) / "askpass"
                    askpass.write_text(
                        f"#!{sys.executable}\nimport os, sys\n"
                        "print('x-access-token' if 'username' in sys.argv[1].lower() "
                        "else os.environ['PV_GIT_TOKEN'])\n"
                    )
                    askpass.chmod(0o700)
                    env.update(GIT_ASKPASS=str(askpass), PV_GIT_TOKEN=self._token)
                command = ["git", *GIT_OPTIONS, "-C", str(path), *args]
                return self._execute(command, env)
        except (OSError, subprocess.SubprocessError):
            raise GitError("No se pudo completar la operación Git") from None
        finally:
            _PROCESSES.release()

    @staticmethod
    def _execute(command: list[str], env: dict[str, str]) -> bytes:
        with subprocess.Popen(command, env=env, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              start_new_session=True) as process:
            output = bytearray()
            total = 0
            deadline = time.monotonic() + PROCESS_TIMEOUT
            try:
                with selectors.DefaultSelector() as selector:
                    assert process.stdout is not None and process.stderr is not None
                    selector.register(process.stdout, selectors.EVENT_READ, True)
                    selector.register(process.stderr, selectors.EVENT_READ, False)
                    while selector.get_map():
                        if time.monotonic() >= deadline:
                            raise GitError("La operación Git excedió sus límites")
                        for key, _ in selector.select(timeout=0.1):
                            chunk = os.read(key.fd, 65536)
                            if not chunk:
                                selector.unregister(key.fileobj)
                                continue
                            total += len(chunk)
                            if total > MAX_OUTPUT:
                                raise GitError("La operación Git excedió sus límites")
                            if key.data:
                                output.extend(chunk)
                process.wait(timeout=max(0.01, deadline - time.monotonic()))
                if process.returncode:
                    raise GitError("No se pudo completar la operación Git")
                return bytes(output)
            finally:
                # Terminate helpers too, including on timeout or output overflow.
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait()

    def _refs(self, path: Path) -> tuple[list[str], list[dict], dict[str, list[str]]]:
        raw = self._run(path, "for-each-ref",
                        "--format=%(refname)%00%(objectname)%00%(*objectname)",
                        "refs/heads/", "refs/tags/")
        branches, tags, decorations = [], [], {}
        for line in raw.decode("utf-8", "replace").splitlines():
            ref, sha, peeled = line.split("\0")
            if ref.startswith("refs/heads/"):
                name = ref[len("refs/heads/"):]
                branches.append(name)
                label = name
            else:
                name = ref[len("refs/tags/"):]
                sha = peeled or sha
                tags.append({"name": name, "sha": sha})
                label = f"tag: {name}"
            decorations.setdefault(sha, []).append(label)
        return branches, tags, decorations

    def _commits(self, path: Path, *revisions: str, count: int) -> list[dict]:
        raw = self._run(path, "log", "--topo-order", f"--max-count={count}", "-z",
                        "--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%B", *revisions, "--")
        fields = raw.decode("utf-8", "replace").split("\0")
        if fields[-1] == "":
            fields.pop()
        if len(fields) % 6:
            raise GitError("No se pudo interpretar el historial Git")
        return [dict(zip(("sha", "parents", "author", "email", "date", "message"),
                         [fields[i], fields[i + 1].split(), *fields[i + 2:i + 6]]))
                for i in range(0, len(fields), 6)]

    def graph(self, project_id: int, branch: str | list[str] | None = None, limit: int = 100) -> dict:
        if type(limit) is not int or not 1 <= limit <= 500:
            raise ValueError("Límite no válido (1–500)")
        with self._locked(project_id) as path:
            branches, tags, decorations = self._refs(path)
            selected = [branch] if isinstance(branch, str) else branch
            if selected is not None and (not isinstance(selected, list) or len(selected) > 100
                or any(not isinstance(b, str) or b not in branches for b in selected)):
                raise ValueError("Rama no válida")
            revisions = [f"refs/heads/{b}" for b in dict.fromkeys(selected)] if selected else ["--branches", "--tags"]
            commits = self._commits(path, *revisions, count=limit + 1) if branches or tags else []
            truncated = len(commits) > limit
            commits = commits[:limit]
            for commit in commits:
                commit["refs"] = decorations.get(commit["sha"], [])
            return {"commits": commits, "branches": branches, "tags": tags,
                    "truncated": truncated}

    def detail(self, project_id: int, sha: str) -> dict:
        """Return a full commit message and changes against its first parent (or empty tree)."""
        if not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{40}", sha):
            raise ValueError("SHA no válido")
        with self._locked(project_id) as path:
            if self._run(path, "cat-file", "-t", sha).strip() != b"commit":
                raise GitError("Objeto Git no válido")
            commit = self._commits(path, sha, count=1)[0]
            base = [commit["parents"][0], sha] if commit["parents"] else [sha]
            common = ["diff-tree", "--root", "--no-commit-id", "-r", "-M",
                      "--no-ext-diff", "--no-textconv", "-z"]
            names = self._run(path, *common, "--name-status", *base, "--").split(b"\0")
            stats = self._run(path, *common, "--numstat", *base, "--").split(b"\0")
            files = []
            i = j = 0
            while i < len(names) - 1 and len(files) < 500:
                status = names[i].decode("ascii")
                filename = names[i + 1]
                i += 2
                if status.startswith(("R", "C")):
                    filename = names[i]
                    i += 1
                additions, deletions, stat_path = stats[j].split(b"\t", 2)
                j += 1
                if not stat_path:  # NUL-delimited rename: old path, new path.
                    j += 2
                files.append({"path": filename.decode("utf-8", "replace"), "status": status,
                              "additions": None if additions == b"-" else int(additions),
                              "deletions": None if deletions == b"-" else int(deletions)})
            return {**commit, "files": files, "files_truncated": i < len(names) - 1}

    def remove(self, project_id: int) -> None:
        """Delete the local mirror; the upstream repository is never touched."""
        with self._locked(project_id, "sync"), self._locked(project_id) as path:
            if path.exists():
                shutil.rmtree(path)

    def has_mirror(self, project_id: int) -> bool:
        return self._path(project_id).is_dir()

    def sync(self, project_id: int, url: str) -> dict:
        # github uses URL validation from this module; defer to avoid an import cycle.
        from app.github import fetch_repository_created_at

        url = validate_github_url(url)
        # Git reads stay safe during a fetch (automatic gc is disabled), so only writers exclude.
        with self._locked(project_id, "sync") as path:
            self.repos_dir.mkdir(parents=True, exist_ok=True)
            if not path.exists():
                self._run(self.repos_dir, "init", "--bare", str(path))
                self._run(path, "remote", "add", "origin", url)
            else:
                self._run(path, "remote", "set-url", "origin", url)
            self._run(path, "config", "--replace-all", "remote.origin.fetch",
                      "+refs/heads/*:refs/heads/*")
            self._run(path, "fetch", "--force", "--prune", "--prune-tags", "--tags",
                      "origin", "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*", auth=True)
            head = self._run(path, "ls-remote", "--symref", "origin", "HEAD", auth=True)
            default = None
            for line in head.decode("utf-8", "replace").splitlines():
                if line.startswith("ref: refs/heads/") and line.endswith("\tHEAD"):
                    default = line[len("ref: refs/heads/"):-len("\tHEAD")]
                    self._run(path, "symbolic-ref", "HEAD", f"refs/heads/{default}")
            timestamps = self._run(path, "log", "--format=%ct", "--branches", "--tags", "--")
            latest = max((int(value) for value in timestamps.splitlines()), default=None)
            return {"default_branch": default,
                    "repo_created_at": fetch_repository_created_at(url, self._token),
                    "last_commit_at": (datetime.fromtimestamp(latest, timezone.utc)
                                       if latest is not None else None)}


def validate_github_url(url: str) -> str:
    """Accept only unambiguous GitHub HTTPS repository URLs."""
    if not isinstance(url, str):
        raise ValueError("URL de GitHub no válida")
    match = re.fullmatch(
        r"https://github\.com/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)/"
        r"([A-Za-z0-9_.-]+)", url
    )
    if not match or match[2] in {".", "..", ".git"}:
        raise ValueError("URL de GitHub no válida")
    repo = match[2].removesuffix(".git")
    if not repo or repo in {".", ".."}:
        raise ValueError("URL de GitHub no válida")
    return f"https://github.com/{match[1]}/{repo}.git"
