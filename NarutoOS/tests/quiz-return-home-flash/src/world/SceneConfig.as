package world
{
    public final class SceneConfig
    {
        public static const BOSS:int = 101;
        public static const RUMOR:int = 102;

        public static function isWorldBoss(sceneId:int):Boolean { return sceneId == BOSS; }
        public static function isRumorScene(sceneId:int):Boolean { return sceneId == RUMOR; }
    }
}
