import React from "react";

export function projectTarget(factory, id) {
  return factory?.managedProjects?.some((project) => project.id === id) ? { managedProjectId: id } : { projectId: id };
}

export default function ProjectTargetOptions({ factory, empty = "New workspace" }) {
  const projects = (factory?.managedProjects ?? []).filter(({ available }) => available);
  const repositories = factory?.projects ?? [];
  return <>
    <option value="">{empty}</option>
    {projects.length > 0 && <optgroup label="Projects">
      {projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </optgroup>}
    {repositories.length > 0 && <optgroup label="Repositories">
      {repositories.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </optgroup>}
  </>;
}
