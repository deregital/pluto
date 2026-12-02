import { LoadingLabel } from "@/components/loading/Skeletons";

export default function HomeLoading() {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 pt-24">
      <LoadingLabel />
    </div>
  );
}
