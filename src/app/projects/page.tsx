import React from 'react';
import { fetchPublishedDocs, sortByDateDesc } from '@/lib/content';
import type { ProjectData } from '@/components/ProjectsSection';
import ProjectsListClient from './ProjectsListClient';

export default async function AllProjectsPage() {
  const raw = await fetchPublishedDocs('projects');
  const projects = sortByDateDesc(raw as unknown as ProjectData[], 'createdAt');

  return <ProjectsListClient initialProjects={projects} />;
}
