// Artifact metadata can lag the completed upload. Deploy only after it is visible.
const repository = process.env.GITHUB_REPOSITORY;
const run = process.env.GITHUB_RUN_ID;
if (!repository || !run || !process.env.GH_TOKEN) throw new Error('GitHub workflow context is required.');
const endpoint = `https://api.github.com/repos/${repository}/actions/runs/${run}/artifacts`;
const deadline = Date.now() + 45000;
while (Date.now() < deadline) {
  const response = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`Artifact metadata request failed (${response.status}).`);
  const { artifacts } = await response.json();
  if (artifacts?.some((artifact) => artifact.name === 'github-pages' && !artifact.expired)) {
    console.log('The Pages artifact is visible and ready to deploy.');
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, 1500));
}
throw new Error('The uploaded Pages artifact is still unavailable. Retry the deployment job.');
