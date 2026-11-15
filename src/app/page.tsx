import React from 'react';
import Hero from '@/components/Hero';
import AboutSection from '@/components/AboutSection';
import ServicesSection, { ServiceData } from '@/components/ServicesSection';
import ProjectsSection, { ProjectData } from '@/components/ProjectsSection';
import ArticlesSection, { ArticleData } from '@/components/ArticlesSection';
import ReviewsSection, { ReviewData } from '@/components/ReviewsSection';
import ContactSection from '@/components/ContactSection';
import { fetchPublishedDocs, fetchVisibleReviews, sortByDateDesc } from '@/lib/content';

// The homepage is a server component: dynamic content is fetched at build
// time and rendered into the static HTML so crawlers see the real titles,
// descriptions, and reviews instead of loading skeletons.
export default async function HomePage() {
  const [rawArticles, rawProjects, rawServices, rawReviews] = await Promise.all([
    fetchPublishedDocs('articles'),
    fetchPublishedDocs('projects'),
    fetchPublishedDocs('services'),
    fetchVisibleReviews(6),
  ]);

  const articles = sortByDateDesc(rawArticles as unknown as ArticleData[], 'publishDate').slice(0, 3);
  const projects = (rawProjects as unknown as ProjectData[]).filter((item) => item.featured).slice(0, 3);
  const services = (rawServices as unknown as ServiceData[]).filter((item) => item.featured).slice(0, 3);
  const reviews = rawReviews as unknown as ReviewData[];

  return (
    <div className="view active" id="home-view">
      <Hero />
      <AboutSection />
      <ServicesSection initialServices={services} />
      <ProjectsSection initialProjects={projects} />
      <ArticlesSection initialArticles={articles} />
      <ReviewsSection initialReviews={reviews} />
      <ContactSection />
    </div>
  );
}
