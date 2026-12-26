'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  IconButton,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Tooltip,
  Typography
} from '@mui/material';
import AccountCircleOutlinedIcon from '@mui/icons-material/AccountCircleOutlined';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import useCurrentUser from '@/hooks/useCurrentUser';
import { postAuth } from '@/lib/auth/client';
import * as styles from '../Navbar/styles';
import ChangePasswordDialog from './ChangePasswordDialog';

/**
 * The account button with its menu.
 * @param {{ theme: object, inDrawer?: boolean }} props inDrawer shows the button as a row of the mobile drawer
 */
export default function AccountMenu({ theme, inDrawer = false }) {
  const { t } = useTranslation();
  const { user } = useCurrentUser();
  const [anchorEl, setAnchorEl] = useState(null);
  const [changingPassword, setChangingPassword] = useState(false);
  const closeMenu = () => setAnchorEl(null);

  const logOut = async () => {
    closeMenu();
    const status = await postAuth('logout');
    // 401: the session had already ended
    if (status !== 200 && status !== 401) return toast.error(t('auth.logOutFailed'));
    window.location.replace('/login');
  };

  const buttonProps = {
    onClick: event => setAnchorEl(event.currentTarget),
    'aria-haspopup': 'menu',
    'aria-expanded': Boolean(anchorEl)
  };

  return (
    <>
      {inDrawer ? (
        <ListItem disablePadding sx={{ mb: 0.5 }}>
          <ListItemButton {...buttonProps} sx={styles.getDrawerListItemButtonStyles(theme)}>
            <ListItemIcon sx={styles.listItemIconStyles}>
              <AccountCircleOutlinedIcon sx={styles.getIconColorStyles(theme)} />
            </ListItemIcon>
            <ListItemText
              primary={user?.username ?? t('auth.account')}
              primaryTypographyProps={{ ...styles.listItemTextStyles, noWrap: true }}
            />
          </ListItemButton>
        </ListItem>
      ) : (
        <Tooltip title={t('auth.account')}>
          <IconButton
            {...buttonProps}
            size="medium"
            aria-label={t('auth.account')}
            // The only way to log out on pages without the drawer, so it shows at every width
            sx={{ ...styles.getIconButtonStyles(theme), display: 'flex' }}
          >
            <AccountCircleOutlinedIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      )}

      <Menu
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={closeMenu}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        {/* A disabled item, because the menu gives the focus to its first other child, and arrow keys start there */}
        {user && (
          <MenuItem disabled divider sx={{ maxWidth: 280, '&.Mui-disabled': { opacity: 1 } }}>
            <Typography variant="body2" color="text.secondary" noWrap>
              {user.username}
            </Typography>
          </MenuItem>
        )}
        <MenuItem
          onClick={() => {
            closeMenu();
            setChangingPassword(true);
          }}
        >
          {t('auth.changePassword')}
        </MenuItem>
        {user?.role === 'admin' && (
          <MenuItem component={Link} href="/admin/users" onClick={closeMenu}>
            {t('auth.manageUsers')}
          </MenuItem>
        )}
        <MenuItem onClick={logOut}>{t('auth.logOut')}</MenuItem>
      </Menu>

      {changingPassword && (
        <ChangePasswordDialog username={user?.username ?? ''} onClose={() => setChangingPassword(false)} />
      )}
    </>
  );
}
