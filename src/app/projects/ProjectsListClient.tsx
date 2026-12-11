'use strict';
'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import EmptyState from '@/components/EmptyState';
import { ProjectData } from '@/components/ProjectsSection';
import { fetchPublishedDocs, sortByDateDesc } from '@/lib/content';
import { stripHtml, parseTechnologies } from '@/lib/text';

const PAGE_SIZE = 9;

type FilterCategory = 'all' | 'web' | 'mobile' | 'tools';

function matchesCategory(project: ProjectData, category: FilterCategory): boolean {
  if (category === 'all') return true;
  const hay = `${project.technologies || ''} ${project.title || ''} ${project.shortDescription || ''}`.toLowerCase();
  if (category === 'mobile') {
    return /flutter|dart|kotlin|android|ios|expo|react native|capacitor/.test(hay);
  }
  if (category === 'tools') {
    return /tauri|gnome|bot|grammy|bun|cli|automation|أتمتة|بوت|إضافة|three\.js|rive/.test(hay);
  }
  return /next\.js|react|html|css|supabase|firebase|tailwind|vercel|cloudflare|salla|سلة/.test(hay);
}

interface Props {
  initialProjects: ProjectData[];
}

export default function ProjectsListClient({ initialProjects }: Props) {
  const [projects, setProjects] = useState<ProjectData[]>(initialProjects);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [searchQuery, setSearchQuery] = useState('');
  const [category, setCategory] = useState<FilterCategory>('all');

  useEffect(() => {
    let active = true;
    fetchPublishedDocs<ProjectData>('projects')
      .then((fresh) => {
        if (!active || fresh.length === 0) return;
        setProjects(sortByDateDesc(fresh, 'createdAt'));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const filteredProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return projects.filter((p) => {
      if (!matchesCategory(p, category)) return false;
      if (!q) return true;
      const haystack = `${p.title || ''} ${p.technologies || ''} ${stripHtml(p.shortDescription)}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [projects, searchQuery, category]);

  const displayedProjects = filteredProjects.slice(0, visibleCount);
  const hasMore = visibleCount < filteredProjects.length;

  return (
    <div className="view active" style={{ paddingTop: '20px', minHeight: '60vh' }}>
      <section>
        <div className="section-header">
          <h1 className="section-title">جميع المشاريع ({filteredProjects.length})</h1>
        </div>

        {projects.length > 0 && (
          <div className="projects-filter-bar">
            <input
              type="search"
              className="projects-search-input"
              placeholder="ابحث باسم المشروع أو التقنية..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setVisibleCount(PAGE_SIZE);
              }}
              aria-label="ابحث في المشاريع"
            />
            <div className="projects-filter-pills" role="group" aria-label="تصنيف المشاريع">
              {(
                [
                  ['all', 'الكل'],
                  ['web', 'تطبيقات ويب'],
                  ['mobile', 'تطبيقات جوال'],
                  ['tools', 'أدوات وبوتات'],
                ] as [FilterCategory, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`projects-filter-pill ${category === key ? 'active' : ''}`}
                  onClick={() => {
                    setCategory(key);
                    setVisibleCount(PAGE_SIZE);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="grid" id="all-projects-grid">
          {filteredProjects.length === 0 && <EmptyState type="projects" />}

          {displayedProjects.map((p) => {
            const targetSlug = p.slug || p.id;
            const techs = parseTechnologies(p.technologies, 3);
            return (
              <div key={p.id} className="card content-in">
                {p.mainImage && (
                  <div className="card-img-wrapper">
                    <img
                      src={p.mainImage}
                      alt={`صورة مشروع ${p.title} - أعمال مصطفى ياسر (جذع)`}
                      className="card-img"
                      loading="lazy"
                    />
                  </div>
                )}
                <div className="card-content">
                  <h3 className="card-title">{p.title}</h3>
                  {techs.length > 0 && (
                    <div className="project-tech-badges">
                      {techs.map((tech) => (
                        <span key={tech} className="project-tech-badge">
                          {tech}
                        </span>
                      ))}
                    </div>
                  )}
                  <p className="card-desc">{stripHtml(p.shortDescription)}</p>
                  <Link href={`/project/${targetSlug}`} className="btn">
                    عرض المشروع
                  </Link>
                </div>
              </div>
            );
          })}
        </div>

        {hasMore && (
          <div style={{ textAlign: 'center', marginTop: '40px' }}>
            <button
              id="load-more-btn"
              className="btn"
              onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
              type="button"
            >
              عرض المزيد
            </button>
          </div>
        )}

        {!hasMore && filteredProjects.length > PAGE_SIZE && (
          <div
            style={{
              textAlign: 'center',
              marginTop: '40px',
              padding: '16px 20px',
              color: 'var(--text-muted)',
              fontSize: '1rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
            }}
          >
            <span>🌱</span>
            <span>أغصان وأفكار جديدة تثمر في الجذع قريباً...</span>
          </div>
        )}
      </section>
    </div>
  );
}
