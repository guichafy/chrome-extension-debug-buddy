import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router-dom';
import type { LucideIconName } from '@/components/ui/lucide-icon';
import { LucideIcon } from '@/components/ui/lucide-icon';
import { cn } from '@/lib/utils';
import {
	SidebarMenu,
	SidebarMenuItem,
	SidebarMenuButton,
	SidebarMenuBadge,
	useSidebar,
} from '@/components/ui/sidebar';

interface NavItem {
	title: string;
	path: string;
	icon: LucideIconName;
	count?: number;
}

interface NavMainProps {
	items: NavItem[];
	className?: string;
}

export function NavMain({ items, className }: NavMainProps) {
	const { t } = useTranslation('layout');
	const { isMobile, setOpenMobile } = useSidebar();
	return (
		<div className={cn('py-2', className)}>
			<nav aria-label={t('nav.section')} className="px-2">
				<SidebarMenu>
					{items.map((item) => (
						<SidebarMenuItem key={item.path}>
							<SidebarMenuButton
								asChild
								className="h-8 gap-2.5 rounded-sm border-l-2 border-transparent text-[13px] text-muted-foreground aria-[current=page]:border-primary aria-[current=page]:bg-accent/70 aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:[&>svg]:text-primary"
							>
								<NavLink
									onClick={() => {
										if (isMobile) setOpenMobile(false);
									}}
									to={item.path}
									end={item.path === '/'}
								>
									<LucideIcon name={item.icon} className="size-4" />
									<span>{item.title}</span>
									{item.count !== undefined && item.count > 0 && (
										<SidebarMenuBadge>{item.count}</SidebarMenuBadge>
									)}
								</NavLink>
							</SidebarMenuButton>
						</SidebarMenuItem>
					))}
				</SidebarMenu>
			</nav>
		</div>
	);
}
