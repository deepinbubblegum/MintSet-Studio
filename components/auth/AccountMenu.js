'use client';

import { useState } from 'react';
import {
  Divider,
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
import { forgetModels } from '@/lib/store';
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
    forgetModels();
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
        {user && (
          <Typography component="li" variant="body2" color="text.secondary" noWrap sx={{ px: 2, py: 1, maxWidth: 280 }}>
            {user.username}
          </Typography>
        )}
        {user && <Divider component="li" />}
        <MenuItem
          onClick={() => {
            closeMenu();
            setChangingPassword(true);
          }}
        >
          {t('auth.changePassword')}
        </MenuItem>
        <MenuItem onClick={logOut}>{t('auth.logOut')}</MenuItem>
      </Menu>

      {changingPassword && (
        <ChangePasswordDialog username={user?.username ?? ''} onClose={() => setChangingPassword(false)} />
      )}
    </>
  );
}
