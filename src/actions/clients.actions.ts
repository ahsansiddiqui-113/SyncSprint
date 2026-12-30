"use server";

import { db } from "@/db";
import { toResult } from "@/lib/errors";
import { requireActor } from "@/lib/session";
import * as svc from "@/server/services/clients";

type ClientInput = {
  name?: string;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  address?: string | null;
  notes?: string | null;
  defaultRateCents?: number | null;
};

export async function listClientsAction(organizationId: string, includeArchived = false) {
  return toResult(async () => {
    const actor = await requireActor();
    return { clients: await svc.listClients(db, actor.id, organizationId, { includeArchived }) };
  });
}

export async function createClientAction(organizationId: string, input: ClientInput & { name: string }) {
  return toResult(async () => {
    const actor = await requireActor();
    const c = (await svc.createClient(db, actor.id, organizationId, input))!;
    return { id: c.id };
  });
}

export async function updateClientAction(organizationId: string, clientId: string, input: ClientInput) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.updateClient(db, actor.id, organizationId, clientId, input);
    return {};
  });
}

export async function setClientArchivedAction(organizationId: string, clientId: string, archived: boolean) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.setClientArchived(db, actor.id, organizationId, clientId, archived);
    return {};
  });
}

export async function deleteClientAction(organizationId: string, clientId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.deleteClient(db, actor.id, organizationId, clientId);
    return {};
  });
}

export async function clientOverviewAction(organizationId: string, clientId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    return { overview: await svc.getClientOverview(db, actor.id, organizationId, clientId) };
  });
}

export async function addContactAction(organizationId: string, clientId: string, input: { name: string; email?: string | null; phone?: string | null; title?: string | null }) {
  return toResult(async () => {
    const actor = await requireActor();
    const c = await svc.addContact(db, actor.id, organizationId, clientId, input);
    return { id: c.id };
  });
}

export async function updateContactAction(organizationId: string, contactId: string, input: { name?: string; email?: string | null; phone?: string | null; title?: string | null }) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.updateContact(db, actor.id, organizationId, contactId, input);
    return {};
  });
}

export async function deleteContactAction(organizationId: string, contactId: string) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.deleteContact(db, actor.id, organizationId, contactId);
    return {};
  });
}

export async function setProjectClientAction(organizationId: string, projectId: string, clientId: string | null) {
  return toResult(async () => {
    const actor = await requireActor();
    await svc.setProjectClient(db, actor.id, organizationId, projectId, clientId);
    return {};
  });
}
