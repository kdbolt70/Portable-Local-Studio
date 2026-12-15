import { brand } from "../branding";

export default function BrandMark({ size = 24, className }) {
  return <img className={className} src={brand.logo} width={size} height={size} alt="" />;
}
