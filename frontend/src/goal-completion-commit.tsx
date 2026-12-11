/** Declared metadata only: a link does not verify Git or imply goal acceptance. */
export function completionCommitUrl(repoUrl: string | null | undefined, sha: string): string | null {
  if (!/^[0-9a-f]{40}$/.test(sha) || sha.length !== 40 || !repoUrl) return null;
  const match = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9_.-]+)$/.exec(repoUrl);
  if (!match || match[0] !== repoUrl) return null;
  const repo = match[2].replace(/\.git$/, '');
  if (!repo || repo === '.' || repo === '..') return null;
  return `https://github.com/${match[1]}/${repo}/commit/${sha}`;
}

export const completionCommitLabel = 'Commit final (referencia declarada, no verificada en Git)';

export function GoalCompletionCommit({ sha, repoUrl }: { sha?: string | null; repoUrl?: string | null }) {
  if (!sha) return null;
  const url = completionCommitUrl(repoUrl, sha);
  return <p className="goal-completion-commit">{completionCommitLabel}: {url ? <a href={url} target="_blank" rel="noopener noreferrer"><code>{sha}</code></a> : <code>{sha}</code>}</p>;
}

export function completionCommitMarkdown(sha: string | null | undefined, repoUrl?: string | null): string {
  if (!sha) return '';
  const url = completionCommitUrl(repoUrl, sha);
  return `${completionCommitLabel}: ${url ? `[${sha}](${url})` : sha}`;
}
