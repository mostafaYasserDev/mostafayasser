import React from 'react';
import { fetchPublishedDocs, sortByDateDesc } from '@/lib/content';
import type { ServiceData } from '@/components/ServicesSection';
import ServicesListClient from './ServicesListClient';

export default async function AllServicesPage() {
  const raw = await fetchPublishedDocs('services');
  const services = sortByDateDesc(raw as unknown as ServiceData[], 'createdAt');

  return <ServicesListClient initialServices={services} />;
}
