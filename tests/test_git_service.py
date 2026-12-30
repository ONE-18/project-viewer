"""Real Git integration tests; local transports are enabled only in this test module."""
import os
from datetime import datetime, timezone
from pathlib import Path
import subprocess

import pytest

import app.git_service as git_service
from app.git_service import validate_github_url
from app.github import fetch_repository_created_at as real_creation_metadata


def git(repo, *args, **dates):
    env = {"PATH": os.defpath, "HOME": str(repo.parent), "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_CONFIG_GLOBAL": os.devnull, "GIT_AUTHOR_NAME": "Test Author",
           "GIT_AUTHOR_EMAIL": "test@example.invalid", "GIT_COMMITTER_NAME": "Test Author",
           "GIT_COMMITTER_EMAIL": "test@example.invalid"}
    env.update(dates)
    return subprocess.check_output(["git", "-C", str(repo), *args], env=env).decode().strip()


@pytest.fixture
def local_repo(tmp_path):
    repo = tmp_path / "source"
    repo.mkdir()
    git(repo, "init", "-b", "main")
    (repo / "hello.txt").write_text("hello\n")
    git(repo, "add", ".")
    git(repo, "commit", "-m", "First commit")
    return repo


@pytest.fixture
def local_service(tmp_path, monkeypatch):
    monkeypatch.setattr("app.github.fetch_repository_created_at", lambda *_: None, raising=False)
    # Explicit test-only override: production validates GitHub and denies file transport.
    monkeypatch.setattr(git_service, "validate_github_url", lambda url: str(Path(url).resolve()))
    monkeypatch.setattr(git_service, "GIT_OPTIONS", [*git_service.GIT_OPTIONS,
                                                   "-c", "protocol.file.allow=always"])
    return git_service.GitService(tmp_path / "cache")


def test_sync_creates_bare_repo_and_updates_and_prunes_refs(local_repo, local_service):
    git(local_repo, "branch", "obsolete")
    git(local_repo, "tag", "light")
    git(local_repo, "tag", "-a", "annotated", "-m", "Version")
    result = local_service.sync(1, str(local_repo))
    assert result == {"default_branch": "main", "repo_created_at": None,
                      "last_commit_at": datetime.fromtimestamp(
                          int(git(local_repo, "log", "-1", "--format=%ct")), timezone.utc)}
    cached = local_service.repos_dir / "1.git"
    assert git(cached, "rev-parse", "--is-bare-repository") == "true"
    assert git(cached, "config", "remote.origin.url") == str(local_repo)
    assert git(cached, "rev-parse", "refs/tags/annotated^{}") == git(local_repo, "rev-parse", "HEAD")
    git(local_repo, "branch", "-D", "obsolete")
    (local_repo / "hello.txt").write_text("hello\nsecond\n")
    git(local_repo, "commit", "-am", "Second commit")
    git(local_repo, "tag", "-f", "light")
    git(local_repo, "tag", "-d", "annotated")
    local_service.sync(1, str(local_repo))
    assert git(cached, "rev-parse", "refs/heads/main") == git(local_repo, "rev-parse", "HEAD")
    assert git(cached, "rev-parse", "refs/tags/light") == git(local_repo, "rev-parse", "HEAD")
    assert "obsolete" not in git(cached, "for-each-ref", "--format=%(refname)")
    assert "annotated" not in git(cached, "for-each-ref", "--format=%(refname)")
    assert git(cached, "rev-parse", "--is-shallow-repository") == "false"


def test_graph_merge_tags_branch_filter_and_limit(local_repo, local_service):
    first = git(local_repo, "rev-parse", "HEAD")
    git(local_repo, "checkout", "-b", "feature")
    (local_repo / "feature.txt").write_text("feature\n")
    git(local_repo, "add", ".")
    git(local_repo, "commit", "-m", "Feature\n\nBody with unicode: á")
    feature = git(local_repo, "rev-parse", "HEAD")
    git(local_repo, "checkout", "main")
    (local_repo / "main.txt").write_text("main\n")
    git(local_repo, "add", ".")
    git(local_repo, "commit", "-m", "Main work")
    git(local_repo, "merge", "--no-ff", "feature", "-m", "Merge feature")
    merge = git(local_repo, "rev-parse", "HEAD")
    git(local_repo, "tag", "-a", "release", "-m", "Release", feature)
    git(local_repo, "tag", "light", first)
    local_service.sync(1, str(local_repo))
    graph = local_service.graph(1)
    assert graph["branches"] == ["feature", "main"]
    assert graph["tags"] == [{"name": "light", "sha": first},
                              {"name": "release", "sha": feature}]
    assert len(graph["commits"]) == 4
    assert graph["truncated"] is False
    top = graph["commits"][0]
    assert top["sha"] == merge and len(top["parents"]) == 2
    assert "main" in top["refs"]
    assert top["author"] == "Test Author" and top["email"] == "test@example.invalid"
    assert top["date"] and top["message"] == "Merge feature\n"
    feat = next(c for c in graph["commits"] if c["sha"] == feature)
    assert {"feature", "tag: release"} <= set(feat["refs"])
    assert "Body with unicode: á" in feat["message"]
    assert {c["sha"] for c in local_service.graph(1, "feature")["commits"]} == {first, feature}
    small = local_service.graph(1, limit=2)
    assert len(small["commits"]) == 2 and small["truncated"] is True
    assert local_service.graph(1, limit=4)["truncated"] is False
    both = local_service.graph(1, ["main", "feature"])
    assert {c["sha"] for c in both["commits"]} == {c["sha"] for c in graph["commits"]}
    assert len(both["commits"]) == len(graph["commits"])
    with pytest.raises(ValueError):
        local_service.graph(1, ["main", "--all"])
    for branch in ["--all", "main~1", "main..feature", "refs/heads/main", "missing"]:
        with pytest.raises(ValueError):
            local_service.graph(1, branch)
    for limit in [0, -1, 501, True, "10"]:
        with pytest.raises(ValueError):
            local_service.graph(1, limit=limit)



def test_detail_root_rename_binary_weird_paths_and_merge(local_repo, local_service):
    root = git(local_repo, "rev-parse", "HEAD")
    strange = "renamed\twith\nnewline ü.txt"
    git(local_repo, "mv", "hello.txt", strange)
    (local_repo / "binary.dat").write_bytes(b"\x00\x01binary\xff")
    (local_repo / "--option.txt").write_text("one\ntwo\n")
    git(local_repo, "add", ".")
    git(local_repo, "commit", "-m", "Rename and binary\n\nFull body")
    changed = git(local_repo, "rev-parse", "HEAD")
    local_service.sync(1, str(local_repo))
    initial = local_service.detail(1, root)
    assert initial["parents"] == []
    assert initial["files"] == [{"path": "hello.txt", "status": "A",
                                  "additions": 1, "deletions": 0}]
    detail = local_service.detail(1, changed)
    assert detail["sha"] == changed and detail["parents"] == [root]
    assert detail["author"] == "Test Author" and detail["email"] == "test@example.invalid"
    assert "Full body" in detail["message"] and detail["date"]
    assert detail["files_truncated"] is False
    files = {f["path"]: f for f in detail["files"]}
    assert files[strange] == {"path": strange, "status": "R100", "additions": 0, "deletions": 0}
    assert files["binary.dat"]["additions"] is None
    assert files["binary.dat"]["deletions"] is None
    assert files["--option.txt"]["additions"] == 2
    git(local_repo, "checkout", "-b", "side")
    (local_repo / "side.txt").write_text("side\n")
    git(local_repo, "add", ".")
    git(local_repo, "commit", "-m", "Side")
    git(local_repo, "checkout", "main")
    git(local_repo, "merge", "--no-ff", "side", "-m", "Merge")
    local_service.sync(1, str(local_repo))
    merge = local_service.detail(1, git(local_repo, "rev-parse", "HEAD"))
    assert len(merge["parents"]) == 2
    assert merge["files"][0]["path"] == "side.txt"  # first-parent comparison
    for sha in ["HEAD", root[:8], "-" + root, root + "^{tree}", "z" * 40]:
        with pytest.raises(ValueError):
            local_service.detail(1, sha)
    with pytest.raises(git_service.GitError):
        local_service.detail(1, "0" * 40)



def test_detail_caps_files_at_500(local_repo, local_service):
    for index in range(502):
        (local_repo / f"file-{index:03}.txt").write_text("content\n")
    git(local_repo, "add", ".")
    git(local_repo, "commit", "-m", "Many files")
    local_service.sync(1, str(local_repo))
    detail = local_service.detail(1, git(local_repo, "rev-parse", "HEAD"))
    assert len(detail["files"]) == 500
    assert detail["files_truncated"] is True


def test_non_commit_objects_fail_safely(local_repo, local_service):
    local_service.sync(1, str(local_repo))
    for spec in ["HEAD^{tree}", "HEAD:hello.txt"]:
        with pytest.raises(git_service.GitError):
            local_service.detail(1, git(local_repo, "rev-parse", spec))


def test_token_is_ephemeral_askpass_only(tmp_path, monkeypatch):
    service = git_service.GitService(tmp_path, token="dummy-test-token")
    seen = []

    def inspect(command, env):
        assert "dummy-test-token" not in repr(command)
        assert not {"GIT_SSH_COMMAND", "GIT_CONFIG_COUNT", "PYTHONPATH"} & env.keys()
        script = Path(env["GIT_ASKPASS"])
        assert "dummy-test-token" not in script.read_text()
        assert script.stat().st_mode & 0o077 == 0
        assert subprocess.check_output([str(script), "Username"], env=env).strip() == b"x-access-token"
        assert subprocess.check_output([str(script), "Password"], env=env).strip() == b"dummy-test-token"
        seen.append(script)
        return b""

    monkeypatch.setenv("GIT_SSH_COMMAND", "evil")
    monkeypatch.setenv("GIT_CONFIG_COUNT", "10")
    monkeypatch.setenv("PYTHONPATH", "evil")
    monkeypatch.setattr(service, "_execute", inspect)
    service._run(tmp_path, "version", auth=True)
    assert seen and not seen[0].exists()
    assert "http.followRedirects=false" in git_service.GIT_OPTIONS
    assert "protocol.allow=never" in git_service.GIT_OPTIONS


def test_environment_isolated_and_hooks_disabled(local_repo, local_service, tmp_path, monkeypatch):
    sentinel = tmp_path / "unsafe"
    hooks = tmp_path / "hooks"
    hooks.mkdir()
    hook = hooks / "reference-transaction"
    hook.write_text(f"#!/bin/sh\ntouch '{sentinel}'\n")
    hook.chmod(0o700)
    monkeypatch.setenv("GIT_CONFIG_COUNT", "1")
    monkeypatch.setenv("GIT_CONFIG_KEY_0", "core.hooksPath")
    monkeypatch.setenv("GIT_CONFIG_VALUE_0", str(hooks))
    monkeypatch.setenv("GIT_DIR", str(tmp_path / "wrong"))
    monkeypatch.setenv("GIT_EXEC_PATH", str(tmp_path / "wrong"))
    monkeypatch.setenv("GIT_TRACE", str(tmp_path / "trace"))
    local_service.sync(1, str(local_repo))
    assert not sentinel.exists() and not (tmp_path / "trace").exists()
    git(local_service.repos_dir / "1.git", "config", "core.hooksPath", str(hooks))
    (local_repo / "hello.txt").write_text("new\n")
    git(local_repo, "commit", "-am", "Update")
    local_service.sync(1, str(local_repo))
    assert not sentinel.exists()


def test_lock_covers_all_operations_and_instances(local_repo, local_service):
    from concurrent.futures import ThreadPoolExecutor

    local_service.sync(1, str(local_repo))
    other = git_service.GitService(local_service.repos_dir)
    sha = git(local_repo, "rev-parse", "HEAD")
    with local_service._locked(1), ThreadPoolExecutor(max_workers=1) as pool:
        for operation in [lambda: other.graph(1), lambda: other.detail(1, sha),
                          lambda: other.remove(1)]:
            with pytest.raises(git_service.BusyError):
                pool.submit(operation).result(timeout=5)
        with other._locked(2):
            pass
    with local_service._locked(1, "sync"), ThreadPoolExecutor(max_workers=1) as pool:
        for operation in [lambda: other.sync(1, str(local_repo)), lambda: other.remove(1)]:
            with pytest.raises(git_service.BusyError):
                pool.submit(operation).result(timeout=5)
    assert other.graph(1)["commits"][0]["sha"] == sha


def test_process_pool_and_safe_errors(tmp_path):
    service = git_service.GitService(tmp_path)
    for _ in range(4):
        assert git_service._PROCESSES.acquire(blocking=False)
    try:
        with pytest.raises(git_service.BusyError):
            service._run(tmp_path, "version")
    finally:
        for _ in range(4):
            git_service._PROCESSES.release()
    with pytest.raises(git_service.GitError) as error:
        service._run(tmp_path, "not-a-command-secret")
    assert "secret" not in str(error.value)
    assert b"git version" in service._run(tmp_path, "version")


def test_subprocess_timeout_and_output_limits(tmp_path, monkeypatch):
    import sys

    service = git_service.GitService(tmp_path)
    monkeypatch.setattr(git_service, "PROCESS_TIMEOUT", 0.1)
    with pytest.raises(git_service.GitError):
        service._execute([sys.executable, "-c", "import time; time.sleep(5)"], {})
    monkeypatch.setattr(git_service, "PROCESS_TIMEOUT", 5)
    monkeypatch.setattr(git_service, "MAX_OUTPUT", 1024)
    for stream in ["stdout", "stderr"]:
        with pytest.raises(git_service.GitError):
            service._execute([sys.executable, "-c",
                              f"import sys; sys.{stream}.write('x'*2048)"], {})


def test_empty_repository_and_invalid_ids(tmp_path, local_service):
    empty = tmp_path / "empty"
    empty.mkdir()
    git(empty, "init", "-b", "main")
    assert local_service.sync(1, str(empty)) == {
        "default_branch": None, "repo_created_at": None, "last_commit_at": None}
    assert local_service.graph(1) == {"commits": [], "branches": [], "tags": [],
                                      "truncated": False}
    for project_id in [0, -1, "../other", True]:
        with pytest.raises(ValueError):
            local_service.graph(project_id)
    with pytest.raises(git_service.GitError):
        local_service.graph(2)


def test_production_denies_local_transports(tmp_path, local_repo):
    service = git_service.GitService(tmp_path)
    for url in ["file:///somewhere", "ext::evil", "ssh://github.com/a/b"]:
        with pytest.raises(ValueError):
            service.sync(1, url)
    with pytest.raises(git_service.GitError):
        service._run(tmp_path, "ls-remote", local_repo.as_uri())


def test_symlink_repo_is_rejected(tmp_path, local_repo, local_service):
    local_service.repos_dir.mkdir()
    (local_service.repos_dir / "1.git").symlink_to(local_repo, target_is_directory=True)
    with pytest.raises(git_service.GitError):
        local_service.graph(1)
    with pytest.raises(git_service.GitError):
        local_service.sync(1, str(local_repo))
    assert git(local_repo, "remote") == ""


def test_default_graph_page_is_100_and_metadata_is_bounded(local_repo, local_service):
    tree = git(local_repo, "rev-parse", "HEAD^{tree}")
    parent = git(local_repo, "rev-parse", "HEAD")
    for index in range(101):
        parent = git(local_repo, "commit-tree", tree, "-p", parent, "-m", f"Commit {index}")
    git(local_repo, "update-ref", "refs/heads/main", parent)
    local_service._token = "dummy-test-token"
    local_service.sync(1, str(local_repo))
    result = local_service.graph(1)
    assert len(result["commits"]) == 100 and result["truncated"] is True
    assert len(local_service.graph(1, limit=500)["commits"]) == 102
    assert "dummy-test-token" not in git(local_service.repos_dir / "1.git", "config", "--list")


def test_detail_modified_deleted_and_empty_commit(local_repo, local_service):
    (local_repo / "hello.txt").write_text("replacement\nsecond\n")
    git(local_repo, "commit", "-am", "Modify")
    modified = git(local_repo, "rev-parse", "HEAD")
    git(local_repo, "rm", "hello.txt")
    git(local_repo, "commit", "-m", "Delete")
    deleted = git(local_repo, "rev-parse", "HEAD")
    git(local_repo, "commit", "--allow-empty", "-m", "Empty")
    local_service.sync(1, str(local_repo))
    assert local_service.detail(1, modified)["files"] == [
        {"path": "hello.txt", "status": "M", "additions": 2, "deletions": 1}]
    assert local_service.detail(1, deleted)["files"] == [
        {"path": "hello.txt", "status": "D", "additions": 0, "deletions": 2}]
    assert local_service.detail(1, git(local_repo, "rev-parse", "HEAD"))["files"] == []


def test_filesystem_errors_are_safe(tmp_path, local_repo, monkeypatch):
    root = tmp_path / "not-a-directory-secret"
    root.write_text("occupied")
    service = git_service.GitService(root)
    monkeypatch.setattr(git_service, "validate_github_url", lambda url: str(local_repo))
    with pytest.raises(git_service.GitError) as error:
        service.sync(1, str(local_repo))
    assert "secret" not in str(error.value)


@pytest.mark.parametrize("url, expected", [
    ("https://github.com/owner/repo", "https://github.com/owner/repo.git"),
    ("https://github.com/Owner/repo.git", "https://github.com/Owner/repo.git"),
])
def test_canonical_github_url(url, expected):
    assert validate_github_url(url) == expected


@pytest.mark.parametrize("url", [
    "http://github.com/a/b", "ssh://github.com/a/b", "git@github.com:a/b",
    "https://user:secret@github.com/a/b", "https://github.com:443/a/b",
    "https://github.com.evil/a/b", "https://other.com/a/b",
    "https://github.com/a/b?x=1", "https://github.com/a/b#fragment",
    "https://github.com/a/b/extra", "https://github.com/a/..",
    "https://github.com/a/b%2fc", "https://github.com/a/b\n", "file:///a/b",
    "https://github.com/a/b?", "https://github.com/a/b#", "https://github.com/-a/b",
])
def test_rejects_unsafe_urls(url):
    with pytest.raises(ValueError):
        validate_github_url(url)


def test_last_commit_uses_max_committer_date_across_all_branch_and_tag_history(local_repo, local_service):
    tree = git(local_repo, "rev-parse", "HEAD^{tree}")
    root = git(local_repo, "rev-parse", "HEAD")

    def commit(parent, year):
        return git(local_repo, "commit-tree", tree, "-p", parent, "-m", "Dated commit",
                   GIT_AUTHOR_DATE="2099-01-01T00:00:00Z",
                   GIT_COMMITTER_DATE=f"{year}-01-01T03:00:00+03:00")

    ancestor = commit(root, 2040)
    git(local_repo, "update-ref", "refs/heads/main", commit(ancestor, 2030))
    git(local_repo, "update-ref", "refs/heads/side", commit(root, 2035))
    git(local_repo, "tag", "only-tag", commit(root, 2045))
    assert local_service.sync(1, str(local_repo))["last_commit_at"] == datetime(2045, 1, 1, tzinfo=timezone.utc)
    git(local_repo, "tag", "-d", "only-tag")
    assert local_service.sync(1, str(local_repo))["last_commit_at"] == datetime(2040, 1, 1, tzinfo=timezone.utc)
    git(local_repo, "branch", "-f", "side", commit(root, 2050))
    assert local_service.sync(1, str(local_repo))["last_commit_at"] == datetime(2050, 1, 1, tzinfo=timezone.utc)


def test_sync_includes_upstream_creation_metadata_without_leaking_token(local_repo, local_service, monkeypatch):
    created = datetime(2010, 1, 2, tzinfo=timezone.utc)
    local_service._token = "fake-test-token"

    def metadata(url, token):
        assert url == str(local_repo)
        assert token == "fake-test-token"
        return created

    monkeypatch.setattr("app.github.fetch_repository_created_at", metadata)
    result = local_service.sync(1, str(local_repo))
    assert result["repo_created_at"] == created
    assert "fake-test-token" not in repr(result)


def test_metadata_http_failure_does_not_fail_real_git_sync(local_repo, local_service, monkeypatch):
    import io
    from urllib.error import HTTPError
    from app import github

    seen = []

    class Opener:
        def open(self, request, timeout):
            seen.append(request.full_url)
            raise HTTPError(request.full_url, 403, "secret", {}, io.BytesIO(b"secret"))

    monkeypatch.setattr(github, "build_opener", lambda *_: Opener())
    monkeypatch.setattr(github, "fetch_repository_created_at",
                        lambda _url, token: real_creation_metadata("https://github.com/owner/repo", token))
    result = local_service.sync(1, str(local_repo))
    assert result["repo_created_at"] is None
    assert result["last_commit_at"] is not None
    assert seen == ["https://api.github.com/repos/owner/repo"]
