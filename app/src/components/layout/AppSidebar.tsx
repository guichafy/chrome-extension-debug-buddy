import React from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router-dom';
import type { LucideIconName } from '@/components/ui/lucide-icon';
import { LanguageSwitcher } from '@/components/layout/LanguageSwitcher';
import { NavMain } from '@/components/layout/NavMain';
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuItem,
	SidebarMenuButton,
} from '@/components/ui/sidebar';
import { version } from '../../../package.json';

type AppSidebarProps = React.ComponentProps<typeof Sidebar>;

export function AppSidebar({ ...props }: AppSidebarProps) {
	const { t } = useTranslation('layout');
	const navItems: Array<{ title: string; path: string; icon: LucideIconName; count: number }> = [
		{ title: t('nav.commandCenter'), path: '/command-center', icon: 'layout', count: 0 },
		{ title: t('nav.rulesLab'), path: '/rules-lab', icon: 'flask', count: 0 },
		{ title: t('nav.sessions'), path: '/sessions', icon: 'film', count: 0 },
		{ title: t('nav.privacy'), path: '/settings/privacy', icon: 'shield', count: 0 },
	];

	return (
		<Sidebar collapsible="offcanvas" {...props}>
			<SidebarHeader className="h-12 justify-center border-b px-3">
				<SidebarMenu>
					<SidebarMenuItem>
						<SidebarMenuButton asChild className="data-[slot=sidebar-menu-button]:!p-1.5">
							<NavLink to="/" className="gap-2.5">
								<img
									src="/images/logo-mark.svg"
									alt={t('sidebar.logoAlt')}
									className="h-5 w-5 shrink-0"
								/>
								<span className="text-[13.5px] font-semibold tracking-[-0.02em] text-foreground">
									Debug Buddy
								</span>
							</NavLink>
						</SidebarMenuButton>
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarHeader>
			<SidebarContent>
				<NavMain items={navItems} />
			</SidebarContent>
			<SidebarFooter className="border-t pb-3">
				<SidebarMenu>
					<SidebarMenuItem className="px-1 pt-2">
						<LanguageSwitcher />
					</SidebarMenuItem>
					<SidebarMenuItem>
						<div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2 pt-1 text-xs text-muted-foreground">
							<a
								href="https://github.com/guichafy/chrome-extension-debug-buddy"
								target="_blank"
								rel="noopener noreferrer"
								className="font-medium text-foreground hover:underline"
							>
								{t('sidebar.contribute')}
							</a>
							<span className="text-[11px]">{t('sidebar.version', { version })}</span>
							<span className="text-[11px]">{t('sidebar.copyright')}</span>
						</div>
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarFooter>
		</Sidebar>
	);
}
