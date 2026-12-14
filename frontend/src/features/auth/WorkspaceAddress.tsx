import { useTranslation } from "react-i18next";
import { FrontPageLink, usePlace, workspaceAddress } from "../../app/place";
import { Icon } from "../../components/Icon";

/**
 * Shows which workspace's address this page is on, with the way out to the
 * front page for someone who meant a different one.
 */
export const WorkspaceAddress = () => {
  const { t } = useTranslation();
  const { site, slug } = usePlace();
  if (!slug) return null;
  const address = workspaceAddress(site, slug);
  return (
    <div className="address-chip">
      <Icon name="globe" size={16} />
      <span className="address mono" title={address}>
        {address}
      </span>
      <FrontPageLink>{t("workspace.otherAddress")}</FrontPageLink>
    </div>
  );
};
